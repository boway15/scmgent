const FEISHU_BASE = 'https://open.feishu.cn/open-apis';

let cachedToken: { token: string; expiresAt: number } | null = null;

function looksLikePlaceholderCredential(value: string): boolean {
  const v = value.trim();
  if (!v) return true;
  return /^(cli_)?x{4,}|your_|change-?me|placeholder|example|todo/i.test(v);
}

function formatFeishuAuthError(msg: string | undefined, appId: string, appSecret: string): string {
  const detail = msg?.trim() || 'unknown';
  if (detail.toLowerCase().includes('invalid param')) {
    const hints: string[] = [];
    if (looksLikePlaceholderCredential(appId)) {
      hints.push('FEISHU_APP_ID 仍为占位符或未填');
    }
    if (looksLikePlaceholderCredential(appSecret)) {
      hints.push('FEISHU_APP_SECRET 仍为占位符或未填');
    }
    if (hints.length) {
      return `Feishu auth failed: ${detail}（${hints.join('；')}）。请在飞书开放平台创建自建应用，复制 App ID（cli_ 开头）与 App Secret 到 .env，重建 web 容器。多维表格 app_token 不能替代这两项。`;
    }
    return `Feishu auth failed: ${detail}。请核对 .env 中 FEISHU_APP_ID / FEISHU_APP_SECRET 是否与飞书开放平台一致，并确认应用已开通「多维表格」权限且已加入目标 Base 协作者。`;
  }
  return `Feishu auth failed: ${detail}`;
}

export async function getTenantAccessToken(): Promise<string> {
  const appId = process.env.FEISHU_APP_ID?.trim();
  const appSecret = process.env.FEISHU_APP_SECRET?.trim();

  if (!appId || !appSecret) {
    throw new Error('FEISHU_APP_ID and FEISHU_APP_SECRET are required');
  }

  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.token;
  }

  const res = await fetch(`${FEISHU_BASE}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });

  const data = (await res.json()) as {
    code: number;
    tenant_access_token?: string;
    expire?: number;
    msg?: string;
  };

  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(formatFeishuAuthError(data.msg, appId, appSecret));
  }

  cachedToken = {
    token: data.tenant_access_token,
    expiresAt: Date.now() + (data.expire ?? 7200) * 1000 - 60_000,
  };

  return cachedToken.token;
}

export type FeishuReceiveIdType = 'chat_id' | 'open_id' | 'user_id' | 'email';

export type SendFeishuMessageParams = {
  receiveIdType: FeishuReceiveIdType;
  receiveId: string;
  msgType: 'text' | 'interactive' | 'post';
  content: string | Record<string, unknown>;
};

export type SendFeishuMessageResult = {
  messageId: string | null;
};

export async function sendFeishuMessage(
  params: SendFeishuMessageParams,
): Promise<SendFeishuMessageResult> {
  const receiveId = params.receiveId?.trim();
  if (!receiveId) {
    throw new Error('Feishu receive_id is required');
  }

  const token = await getTenantAccessToken();
  const content =
    typeof params.content === 'string' ? params.content : JSON.stringify(params.content);

  const res = await fetch(
    `${FEISHU_BASE}/im/v1/messages?receive_id_type=${encodeURIComponent(params.receiveIdType)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        receive_id: receiveId,
        msg_type: params.msgType,
        content,
      }),
    },
  );

  const body = (await res.json()) as {
    code: number;
    msg?: string;
    data?: { message_id?: string };
  };

  if (!res.ok || body.code !== 0) {
    throw new Error(`Feishu message failed ${res.status}: ${body.msg ?? JSON.stringify(body)}`);
  }

  return { messageId: body.data?.message_id ?? null };
}

export async function sendFeishuGroupMessage(text: string): Promise<void> {
  const chatId = process.env.FEISHU_ALERT_CHAT_ID;
  if (!chatId) {
    console.warn('[feishu] FEISHU_ALERT_CHAT_ID not set, skipping message push');
    return;
  }

  await sendFeishuMessage({
    receiveIdType: 'chat_id',
    receiveId: chatId,
    msgType: 'text',
    content: JSON.stringify({ text }),
  });
}

export type FeishuBotChat = {
  chatId: string;
  name: string;
  chatMode?: string;
  external?: boolean;
};

export type FeishuChatMember = {
  openId: string;
  name: string;
  isAgent?: boolean;
};

/** 拉取机器人所在群的成员（open_id），用于推送目标与 @ 负责人 */
export async function listChatMembers(chatId: string): Promise<FeishuChatMember[]> {
  const token = await getTenantAccessToken();
  const members: FeishuChatMember[] = [];
  let pageToken = '';

  do {
    const url = new URL(`${FEISHU_BASE}/im/v1/chats/${encodeURIComponent(chatId)}/members`);
    url.searchParams.set('member_id_type', 'open_id');
    url.searchParams.set('page_size', '100');
    if (pageToken) url.searchParams.set('page_token', pageToken);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as {
      code: number;
      msg?: string;
      data?: {
        items?: Array<{
          member_id?: string;
          name?: string;
          is_agent?: boolean;
        }>;
        has_more?: boolean;
        page_token?: string;
      };
    };

    if (body.code !== 0) {
      throw new Error(`Feishu list chat members failed: ${body.msg ?? body.code}`);
    }

    for (const item of body.data?.items ?? []) {
      const openId = item.member_id?.trim();
      if (!openId || item.is_agent) continue;
      members.push({
        openId,
        name: item.name?.trim() || openId,
        isAgent: Boolean(item.is_agent),
      });
    }

    pageToken = body.data?.has_more ? (body.data.page_token ?? '') : '';
  } while (pageToken);

  return members;
}

export async function listBotChats(): Promise<FeishuBotChat[]> {
  const token = await getTenantAccessToken();
  const chats: FeishuBotChat[] = [];
  let pageToken = '';

  do {
    const url = new URL(`${FEISHU_BASE}/im/v1/chats`);
    url.searchParams.set('page_size', '100');
    if (pageToken) url.searchParams.set('page_token', pageToken);

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as {
      code: number;
      msg?: string;
      data?: {
        items?: Array<{
          chat_id?: string;
          name?: string;
          chat_mode?: string;
          external?: boolean;
        }>;
        has_more?: boolean;
        page_token?: string;
      };
    };

    if (body.code !== 0) {
      throw new Error(`Feishu list chats failed: ${body.msg ?? body.code}`);
    }

    for (const item of body.data?.items ?? []) {
      if (!item.chat_id) continue;
      chats.push({
        chatId: item.chat_id,
        name: item.name?.trim() || item.chat_id,
        chatMode: item.chat_mode,
        external: item.external,
      });
    }

    pageToken = body.data?.has_more ? (body.data.page_token ?? '') : '';
  } while (pageToken);

  return chats;
}
