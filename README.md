# Blog-Firefly-Publisher

[发布接口](src/index.ts) 负责校验稿件、按 slug 匹配已有文章并提交到 Firefly。接口接收 `POST /publish`，请求体为 `{"posts":["Markdown 来稿", "Markdown 来稿"]}`，每篇可以传完整的 Markdown 原文。请求头为 `Authorization: Bearer <发布密钥>`。有变化时，一次 GitHub GraphQL 写入会创建一个 commit 并更新 `main`。响应的 `posts` 数组返回每篇文章的 `created`、`updated` 或 `unchanged` 结果，有变化的文章共享同一个 `commitUrl`。

部署时，将 `GITHUB_TOKEN` 和 `PUBLISH_TOKEN` 放进仓库之外的密钥文件。前者是仅授权此仓库、权限为 `Contents: Read and write` 的 GitHub 令牌，后者是客户端使用的随机密钥。安装依赖并用 Wrangler 登录 Cloudflare 后部署。

```sh
pnpm install --frozen-lockfile
pnpm exec wrangler login
pnpm exec wrangler deploy --secrets-file "$FIREFLY_SECRETS_FILE"
```

其中 `FIREFLY_SECRETS_FILE` 指向上述密钥文件。部署完成后，客户端使用 Worker 地址加 `/publish`。`main` 上仅修改 `src/content/posts/` 的提交由站点托管端构建，代码变更仍触发 GitHub 的检查与构建工作流。

## 用 GitHub Actions 部署

在 Publisher 仓库的 **Settings → Secrets and variables → Actions** 添加以下仓库级 Secrets。

| Secret | 用途 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账号 ID |
| `CLOUDFLARE_API_TOKEN` | 有 **Edit Cloudflare Workers** 权限的令牌 |
| `BLOG_FIREFLY_REPO_TOKEN` | 只授权博客仓库、权限为 **Contents: Read and write** 的 GitHub 令牌 |
| `PUBLISH_TOKEN` | 与 QuickAdd 中的发布密钥相同 |

推送到 `main` 会自动部署，也可以在 **Actions → Deploy Publisher → Run workflow** 手动运行。工作流会先做类型检查，再把 `BLOG_FIREFLY_REPO_TOKEN` 作为 Worker 的 `GITHUB_TOKEN` 上传。
