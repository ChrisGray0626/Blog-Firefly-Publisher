# DEVELOPMENT

## 本地运行

使用 Node.js 22.23.4 或更高版本及 pnpm 11.23.0。在现有项目目录中安装依赖并运行类型检查。

```sh
pnpm install --frozen-lockfile
pnpm check
```

若要联调，将 [wrangler.jsonc](wrangler.jsonc) 指向专门用于验证的博客仓库或分支，并在项目根目录创建由 Git 忽略的 `.dev.vars`。

```dotenv
GITHUB_TOKEN=替换为测试仓库令牌
PUBLISH_TOKEN=替换为本地发布密钥
```

运行 `pnpm dev` 后，用终端显示的本地 Worker 地址调用 [README 中的发布接口示例](README.md#发布第一篇文章)。本地 Worker 调用的仍是真实 GitHub API，会向配置的目标分支写入 commit。

## 代码职责

| 文件 | 职责 |
| --- | --- |
| [src/index.ts](src/index.ts) | 处理 HTTP 请求、Bearer 鉴权和响应，串联发布流程 |
| [src/sync-post-content.ts](src/sync-post-content.ts) | 校验请求，读取 `slug`，规划文件创建、更新和移动 |
| [src/github.ts](src/github.ts) | 读取目标分支快照，在同一个 commit 内完成文件增删 |
| [examples/quickadd/publish-posts-worker.js](examples/quickadd/publish-posts-worker.js) | 从 Obsidian 选稿，映射 Firefly 属性，组装 `分类/标题.md` 和最终 Markdown |

QuickAdd 负责笔记属性、字段映射和路径命名。Publisher 接收部署配置及 `{ path, content }`，从成稿读取固定的 `slug`，按原始内容写入 GitHub。新增博客集成时，将站点相关的规则放在对应客户端。

Firefly 的 frontmatter 字段 `updated` 由 QuickAdd 生成。它取 `update_time` 中的 `YYYY-MM-DD`，仅在日期有效且晚于 `blog_published` 时写入成稿。`status: "updated"` 表示 Publisher 更新了稿件文件，两者各自独立。

调整发布流程时，保持以下行为：

- `slug` 决定稿件身份。新 `slug` 创建稿件，同一 `slug` 以本次路径为准。
- 一批变更只产生一个 commit。移动稿件时，新路径的写入与旧路径的删除一起提交。
- GitHub 提交使用读取快照时的分支头作为前提。路径冲突或分支头变更时返回 HTTP 409。
- 响应沿用请求顺序。QuickAdd 用这个顺序把发布结果关联到本地文章标题。

## 验证改动

`pnpm check` 运行 TypeScript 类型检查。修改 QuickAdd 示例后，可用 `node --check examples/quickadd/publish-posts-worker.js` 检查脚本语法。

验证更新时间时，检查晚于发布日期的 `update_time` 是否生成 `updated`，以及缺失、无效、同日或更早的时间是否省略该字段。重复生成同一份成稿时，确认 `updated` 和 Markdown 内容保持一致。

用 `pnpm exec wrangler deploy --dry-run` 检查 Worker 能否打包。涉及发布逻辑的改动，在测试分支上核对新建、同路径更新、重复提交无变化、同一 `slug` 移动及目标路径冲突。批量发布时，确认 GitHub 只新增一个 commit，移动发生时旧路径已在该 commit 中删除。

## 用 GitHub Actions 部署

内置的 [Deploy Publisher 工作流](.github/workflows/deploy.yml) 会先运行类型检查，再部署 Worker。可通过推送到 Publisher 仓库的 `main` 分支触发，也可在 **Actions → Deploy Publisher → Run workflow** 中选择 `main` 手动运行。部署目标读取仓库中的 [wrangler.jsonc](wrangler.jsonc)。

在 Publisher 仓库的 **Settings → Secrets and variables → Actions** 添加下列仓库级 Secrets。

| Secret | 用途 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | 部署 Worker 的 Cloudflare 账号 ID |
| `CLOUDFLARE_API_TOKEN` | 有 **Edit Cloudflare Workers** 权限的令牌 |
| `BLOG_FIREFLY_REPO_TOKEN` | 目标博客仓库的 **Contents: Read and write** 令牌。工作流将它作为 Worker 的 `GITHUB_TOKEN` 上传 |
| `PUBLISH_TOKEN` | 客户端调用发布接口时使用的密钥 |
