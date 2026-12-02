const FEISHU_NAME_BLOCKED = '飞书用户姓名由飞书同步，不支持修改';
const NAME_EMPTY = '姓名不能为空';
const NAME_TOO_LONG = '姓名不能超过 100 个字符';

export type UserNameUpdateValidation =
  | { ok: true; name: string }
  | { ok: false; message: string };

/** Super-admin PATCH name: non-Feishu users only; trim + length 1..100. */
export function validateAdminUserNameUpdate(
  feishuUserId: string | null | undefined,
  rawName: string,
): UserNameUpdateValidation {
  if (feishuUserId != null && String(feishuUserId).trim() !== '') {
    return { ok: false, message: FEISHU_NAME_BLOCKED };
  }
  const name = rawName.trim();
  if (!name) return { ok: false, message: NAME_EMPTY };
  if (name.length > 100) return { ok: false, message: NAME_TOO_LONG };
  return { ok: true, name };
}