import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/PageHeader';

type HelpSection = {
  id: string;
  title: string;
  body: React.ReactNode;
};

const SECTIONS: HelpSection[] = [
  {
    id: 'intro',
    title: '1. 平台简介',
    body: (
      <>
        <p>
          本平台面向<strong>跨境家具供应链</strong>，覆盖商品主数据、多仓库存、安全库存与备货预测、PMC 下单计划、FOB 分账及本地 AI 助手。
          本地开发完成后可通过 ZIP 导入飞书妙搭运行。
        </p>
        <p className="mt-2 text-text-sub">
          默认登录：<code className="rounded bg-muted px-1">admin@scm.local</code>（开发模式免密）。生产环境请配置飞书 OAuth 与
          <code className="rounded bg-muted px-1">ENFORCE_RBAC=true</code>。
        </p>
      </>
    ),
  },
  {
    id: 'quickstart',
    title: '2. 快速上手（推荐顺序）',
    body: (
      <ol className="list-decimal space-y-2 pl-5">
        <li>
          <Link to="/inventory/overview?import=1" className="text-primary hover:underline">库存周转</Link>
          导入库存周转 xlsx，再在{' '}
          <Link to="/data/sales?import=1" className="text-primary hover:underline">销售历史</Link>
          导入日销量宽表 CSV；样例见 <code className="rounded bg-muted px-1">docs/samples/import-fob/</code> 与{' '}
          <code className="rounded bg-muted px-1">docs/samples/xiaoshou/</code>。
        </li>
        <li>
          <Link to="/data/products" className="text-primary hover:underline">商品主数据</Link>
          ：核对 SPU/SKU、商家与补货亮灯。
        </li>
        <li>
          <Link to="/inventory/overview" className="text-primary hover:underline">库存周转</Link>
          ：查看各仓有效库存、ROP 与亮灯状态。
        </li>
        <li>
          <Link to="/inventory/safety" className="text-primary hover:underline">安全库存</Link>
          ：手工维护或点击「本地计算」生成 ROP/EOQ。
        </li>
        <li>
          在{' '}
          <Link to="/inventory/alerts" className="text-primary hover:underline">库存概览</Link>
          勾选 SKU 后批量加入备货，再到{' '}
          <Link to="/pmc/suggestions" className="text-primary hover:underline">备货建议</Link> 导出清单，在迅捷 ERP 下单。
        </li>
        <li>
          <Link to="/procurement/follow-up" className="text-primary hover:underline">采购跟单</Link>
          ：飞书采购镜像，每日同步为三池在途 / 未发。
        </li>
        <li>
          <Link to="/inventory/planning-dashboard" className="text-primary hover:underline">库存看板</Link>
          ：查看库存风险、预测覆盖与今日待办。
        </li>
      </ol>
    ),
  },
  {
    id: 'roles',
    title: '3. 角色与菜单',
    body: (
      <>
        <p>系统预设五种角色，菜单在「系统设置 → 角色与菜单」中按角色勾选可见项：</p>
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-text-sub">
              <th className="p-2 font-normal">角色</th>
              <th className="p-2 font-normal">典型职责</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border/60">
              <td className="p-2">超级管理员</td>
              <td className="p-2 text-text-sub">用户、角色、全部业务菜单</td>
            </tr>
            <tr className="border-b border-border/60">
              <td className="p-2">PMC 计划员</td>
              <td className="p-2 text-text-sub">备货建议、PMC 计划、各页导入</td>
            </tr>
            <tr className="border-b border-border/60">
              <td className="p-2">仓库员</td>
              <td className="p-2 text-text-sub">库存录入、预警处理、跟单查看</td>
            </tr>
            <tr className="border-b border-border/60">
              <td className="p-2">采购员</td>
              <td className="p-2 text-text-sub">安全库存、预警、跟单跟进、商品主数据</td>
            </tr>
            <tr>
              <td className="p-2">只读查看</td>
              <td className="p-2 text-text-sub">看板、库存、计划只读</td>
            </tr>
          </tbody>
        </table>
      </>
    ),
  },
  {
    id: 'products',
    title: '4. 商品主数据',
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>
          <strong>SPU</strong>：款式/系列（如「北欧布艺单人沙发」）；可设置 SPU 级 MOQ（主商品起订量）。
        </li>
        <li>
          <strong>SKU</strong>：可售规格（颜色、尺寸等），归属 SPU；支持默认供货商家。
        </li>
        <li>
          <strong>商家</strong>：供应商主数据；SKU 导入时可自动创建。
        </li>
      </ul>
    ),
  },
  {
    id: 'replenish-light',
    title: '5. 补货亮灯机制',
    body: (
      <>
        <p>每个 SKU 可设置备货亮灯，影响库存概览里的建议备货。备货清单不再每日自动生成，需在库存概览勾选后加入。</p>
        <table className="mt-3 w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-text-sub">
              <th className="p-2 font-normal">亮灯</th>
              <th className="p-2 font-normal">含义</th>
              <th className="p-2 font-normal">补货行为</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-border/60">
              <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-red-500" /> 红灯</td>
              <td className="p-2">必补 SKU</td>
              <td className="p-2 text-text-sub">有效库存低于 ROP 时，库存概览计入建议备货</td>
            </tr>
            <tr className="border-b border-border/60">
              <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-400" /> 黄灯</td>
              <td className="p-2">联动 SKU</td>
              <td className="p-2 text-text-sub">仅当同 SPU 下有红灯 SKU 也需备货时才建议备货（如沙发不同颜色）</td>
            </tr>
            <tr>
              <td className="p-2"><span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" /> 绿灯</td>
              <td className="p-2">不补 SKU</td>
              <td className="p-2 text-text-sub">不计入建议备货（仍可记录缺货预警）</td>
            </tr>
          </tbody>
        </table>
        <p className="mt-3 text-text-sub">
          在 <Link to="/inventory/overview" className="text-primary hover:underline">库存周转</Link> 可查看「可补 / 不补」；在商品主数据 SKU 列表可修改亮灯。
        </p>
      </>
    ),
  },
  {
    id: 'inventory',
    title: '6. 库存与补货',
    body: (
      <ul className="list-disc space-y-2 pl-5">
        <li>
          <strong>本仓有效</strong> = 可售 + 在途（发运单指定目的仓）；<strong>未发</strong> 为出货前 SKU 级网络池，不定目的仓。
        </li>
        <li>
          <strong>US 仓网</strong>：美西/美东等仓可互调，单仓低于 ROP 但仓网合计充足时可能推迟补货。
        </li>
        <li>
          <strong>安全库存</strong>：交期之外多留的天数，默认 14 天，件数按日均销量自动算。工厂交期按商品上的供应商简称维护，默认 50 天；海运和入仓按目的仓默认。
        </li>
        <li>
          <strong>缺货预警</strong>：每日任务检测（或手动触发 <code className="rounded bg-muted px-1">POST /api/tasks/stock-alert</code>），支持飞书群推送（需配置环境变量）。
        </li>
        <li>
          <strong>备货建议</strong>：只从库存概览加入，不随每日任务自动生成。导出后可在迅捷下单。
        </li>
      </ul>
    ),
  },
  {
    id: 'pmc',
    title: '7. PMC 计划与采购跟单',
    body: (
      <>
        <p>PMC 计划 = 向家具工厂/商家下发的 SKU×数量×交期需求（非正式采购单）：</p>
        <ul className="mt-2 list-disc space-y-2 pl-5">
          <li>状态流转：草稿 → 已确认 → 进行中 → 已完成 / 已取消</li>
          <li>一个计划对应一个商家 + 一个目标仓</li>
          <li>确认计划后系统自动生成采购跟单台账（内部跟进用，非 PO 审批）</li>
          <li>支持导出 CSV / XLSX 发给商家</li>
        </ul>
      </>
    ),
  },
  {
    id: 'import',
    title: '8. 数据导入',
    body: (
      <>
        <p>各业务页右上角「导入」按钮打开右侧抽屉，支持 CSV 粘贴或文件上传，导入前可先「预览校验」：</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-text-sub">
          <li>
            <Link to="/data/products?import=1" className="text-primary hover:underline">商品主数据</Link>
            ：SKU / 供应商批量导入
          </li>
          <li>
            <Link to="/inventory/overview?import=1" className="text-primary hover:underline">库存周转</Link>
            ：库存周转 xlsx（大表后台导入）
          </li>
          <li>
            <Link to="/data/sales?import=1" className="text-primary hover:underline">销售历史</Link>
            ：xiaoshou 日销量宽表
          </li>
          <li>
            <Link to="/data/forecast" className="text-primary hover:underline">销售预测</Link>
            ：销售历史等见上文；<strong>运营校准 CSV 导入</strong>见{' '}
            <a href="#forecast-review" className="text-primary hover:underline">§9 销售预测与运营校准</a>
          </li>
          <li>
            <Link to="/inventory/safety?import=1" className="text-primary hover:underline">安全库存</Link>
            ：库存策略 CSV
          </li>
          <li>
            <Link to="/pmc/list?import=1" className="text-primary hover:underline">下单计划</Link>
            ：PMC 计划行 + 商家/日期
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'forecast-review',
    title: '9. 销售预测与运营校准',
    body: (
      <>
        <p>
          PMC 在{' '}
          <Link to="/data/forecast" className="text-primary hover:underline">销售预测</Link>
          生成<strong>草稿版本</strong>后，运营可在「复核与发布 → 复核数据矩阵」中确认或调整预测；发布后补货与需求计划读取<strong>已发布版本</strong>。
          每个正式开始月（当月及未来）原则上<strong>仅保留一版已发布正式预测</strong>（全平台全量）；列表再次「生成预测」时，若该月已有草稿会直接打开，不会重复建版。若需调整已发布版，须先「撤回为草稿」，再校准或「重新全量预测」后重新发布。
          开始月早于当月的<strong>回测草稿</strong>仅供准确率复盘，不可发布，<strong>不占用正式月名额</strong>，不参与备货/补货消费。
        </p>
        <h3 className="mt-4 font-medium text-text-main">正式月度运营要点</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-text-sub">
          <li>
            <strong>重新全量预测</strong>（草稿详情）：按最新销量重算系统日均（<code className="rounded bg-muted px-1">forecast_daily_avg</code>
            ），<strong>不覆盖</strong>已导入或手填的校准日均。
          </li>
          <li>
            <strong>清校准</strong>（发布前，仅草稿）：复核矩阵主工具栏可清空校准；无筛选=整版清空，带项目组/平台/区域/SKU/绝对月/分层筛选=仅清空匹配行。
          </li>
          <li>正式月不支持按项目组或 SKU 局部生成；局部试算请选早于当月的回测开始月。</li>
        </ul>
        <h3 className="mt-4 font-medium text-text-main">推荐协作流程</h3>
        <ol className="mt-2 list-decimal space-y-2 pl-5 text-text-sub">
          <li>PMC：版本列表 →「生成预测」，得到草稿（如 DRAFT-…）。</li>
          <li>
            矩阵上方将<strong>平台展示切为「分平台」</strong>（勿用「合计」），按需筛选 SKU/分层/T99 待校准。
          </li>
          <li>
            点击「<strong>导出校准表</strong>」（xlsx：暖橙列是要填写的生效日均，灰底列是过去 6 个完整月的对照日均）或「导出明细」，把文件发给运营修改。
          </li>
          <li>
            运营<strong>只填写有异议行的「校准值」</strong>；未改的行留空即可。可选填「调整原因」，留空则系统写入「导入」。
          </li>
          <li>草稿矩阵点击「导入校准」→ 预览并校验 → 确认导入 → PMC 在版本详情「发布草稿」。</li>
        </ol>
        <h3 className="mt-4 font-medium text-text-main">导入规则（摘要）</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-text-sub">
          <li>仅<strong>草稿版本</strong>可导入；只写入校准日均，不覆盖系统预测。</li>
          <li>新导出的明细以「绝对月」和「校准值」为准，「实际日均」列忽略，没有「时段」列也可以导入。</li>
          <li>带「时段=历史」的旧文件会跳过那些行；带「时段=未来」的旧文件仍可导入。</li>
          <li>平台列须为 AMAZON 等分平台码，<strong>「全平台」行会拒绝</strong>。</li>
          <li>
            宽表/校准表/明细：空 → 跳过；数值与<strong>系统预测</strong>相同 → 跳过（不写入校准）；仅与系统不一致时写入校准值，备注「导入」。列名含「历史」（如 2026-06历史日均）不校验、不写入。
          </li>
        </ul>
        <p className="mt-3 text-text-sub">
          设计说明见{' '}
          <code className="rounded bg-muted px-1">docs/superpowers/specs/2026-11-03-forecast-calibration-import-design.md</code>
        </p>
      </>
    ),
  },
  {
    id: 'fob',
    title: '10. FOB 分账',
    body: (
      <p>
        头程物流费用分摊：创建 FOB 分账单 → 导入拖车/海运费 CSV → 执行分摊计算。
        商家发货明细导入为预留能力。入口：
        <Link to="/logistics/fob-settlement" className="ml-1 text-primary hover:underline">物流订单 → FOB 分账</Link>。
      </p>
    ),
  },
  {
    id: 'ai',
    title: '11. AI 助手',
    body: (
      <p>
        未配置 Dify 时使用<strong>本地 FAQ</strong>，可解答安全库存、ROP、亮灯机制、PMC 流程等。
        在库存周转点击「问 AI」可携带 SKU 上下文。
        配置 <code className="rounded bg-muted px-1">DIFY_API_KEY_KNOWLEDGE</code> 后切换 Dify RAG；
        补货/预警任务可分别配置 <code className="rounded bg-muted px-1">DIFY_API_KEY_REPLENISHMENT</code>、
        <code className="rounded bg-muted px-1">DIFY_API_KEY_ALERT</code> 增强文案。详见帮助文档或{' '}
        <code className="rounded bg-muted px-1">docs/dify/setup-guide.md</code>。
      </p>
    ),
  },
  {
    id: 'production',
    title: '12. 生产环境检查',
    body: (
      <>
        <p>
          上线前访问 <code className="rounded bg-muted px-1">GET /api/health</code>，确认{' '}
          <code className="rounded bg-muted px-1">runtime.productionReady=true</code>，且{' '}
          <code className="rounded bg-muted px-1">authDevMode=false</code>。
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-text-sub">
          <li>妙搭：`SERVE_STATIC=false`，执行 `miaoda-init-all.sql`，配置 `CRON_SECRET`</li>
          <li>各业务页导入：先 preview 校验；库存/销量大表导入后看抽屉内「最近导入批次」</li>
          <li>PMC：确认计划后使用「确认到货」，不要手工改已完成数量</li>
          <li>看板：关注库存/销量最新日期与任务最近执行时间</li>
        </ul>
        <p className="mt-2 text-text-sub">
          完整清单见 <code className="rounded bg-muted px-1">docs/qa/p0-production-smoke-checklist.md</code>
        </p>
      </>
    ),
  },
  {
    id: 'faq',
    title: '13. 常见问题',
    body: (
      <dl className="space-y-4">
        <div>
          <dt className="font-medium text-text-main">页面空白怎么办？</dt>
          <dd className="mt-1 text-text-sub">按 F12 查看控制台报错；Docker 模式改代码后需 <code className="rounded bg-muted px-1">pnpm docker:up</code> 重新构建，并 Ctrl+F5 强刷。</dd>
        </div>
        <div>
          <dt className="font-medium text-text-main">备货建议为空？</dt>
          <dd className="mt-1 text-text-sub">每日任务不再写入备货清单。请到库存概览勾选 SKU，批量加入备货。</dd>
        </div>
        <div>
          <dt className="font-medium text-text-main">菜单看不到某功能？</dt>
          <dd className="mt-1 text-text-sub">联系管理员在「角色与菜单」中为您的角色勾选对应菜单项。</dd>
        </div>
        <div>
          <dt className="font-medium text-text-main">如何迁移到妙搭？</dt>
          <dd className="mt-1 text-text-sub">执行 <code className="rounded bg-muted px-1">pnpm zip:miaoda</code>，按 docs/miaoda-import-checklist.md 导入 Schema 与自动化任务。</dd>
        </div>
        <div>
          <dt className="font-medium text-text-main">预测校准导入报「全平台」错误？</dt>
          <dd className="mt-1 text-text-sub">
            请在复核矩阵将「平台展示」改为「分平台」后重新「导出明细」，再导入。合计视图导出的「全平台」行无法写库。详见{' '}
            <a href="#forecast-review" className="text-primary hover:underline">销售预测与运营校准</a>。
          </dd>
        </div>
      </dl>
    ),
  },
];

export function HelpCenterPage() {
  return (
    <div className="space-y-6">
      <PageHeader title="帮助中心">
        <Link to="/ai/chat" className="text-sm text-primary hover:underline">
          仍有问题？去问 AI →
        </Link>
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
        <Card className="h-fit lg:sticky lg:top-6">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">目录</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="block rounded-md px-2 py-1.5 text-text-sub hover:bg-muted hover:text-text-main"
              >
                {s.title}
              </a>
            ))}
          </CardContent>
        </Card>

        <div className="space-y-4">
          {SECTIONS.map((s) => (
            <Card key={s.id} id={s.id} className="scroll-mt-6">
              <CardHeader>
                <CardTitle className="text-base">{s.title}</CardTitle>
              </CardHeader>
              <CardContent className="text-sm leading-relaxed text-text-main">{s.body}</CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
  );
}
