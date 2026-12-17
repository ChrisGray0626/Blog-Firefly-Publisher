# Blog-Firefly-Publisher

在 Obsidian 或其他工具里写完文章后，通过一个 HTTP 请求将 Markdown 批量发布到 GitHub 博客仓库。

## 为什么需要 Publisher

写作工具可以生成 Markdown，博客托管服务可以从 GitHub 构建网站。两者之间缺少一个能从写作工具直接调用的发布接口。导出稿件后，还得打开博客仓库，找到对应的文章文件、写入内容并提交。改标题或分类导致路径变化时，还要移走旧文件。

Publisher 把这一步做成运行在 Cloudflare Workers 上的发布接口。写作工具提交 Markdown 成稿和目标路径，Publisher 用 `slug` 识别同一篇文章，决定创建、更新还是移动，并将整批变更写进同一个 commit。博客托管服务随后可照常从 GitHub 构建网站。

## 部署

你需要一个 Cloudflare 账号、一个用于存放文章的 GitHub 仓库，以及 Node.js 22.23.4 或更高版本和 pnpm 11.23.0。

1. 在仓库根目录打开 [wrangler.jsonc](wrangler.jsonc)，将示例配置改为自己的发布目标。

   | 配置项 | 填写示例 |
   | --- | --- |
   | `name` | Worker 名称，例如 `my-blog-publisher` |
   | `GITHUB_REPOSITORY` | 博客仓库，例如 `your-name/your-blog` |
   | `GITHUB_BRANCH` | 博客仓库中的目标分支，例如 `main` |
   | `CONTENT_DIRECTORY` | 文章目录的仓库相对路径，例如 `src/content/posts` |

2. 在仓库之外创建一个 JSON 密钥文件。为目标博客仓库创建仅有 **Contents: Read and write** 权限的 GitHub 令牌，再生成一个用于客户端鉴权的随机密钥。

   ```json
   {
     "GITHUB_TOKEN": "替换为 GitHub 令牌",
     "PUBLISH_TOKEN": "替换为发布密钥"
   }
   ```

3. 在项目根目录运行以下命令，把密钥文件路径换成实际路径。

   ```sh
   pnpm install --frozen-lockfile
   pnpm exec wrangler login
   pnpm exec wrangler deploy --secrets-file "/path/to/publisher-secrets.json"
   ```

部署完成后，将 Wrangler 输出的 Worker 地址加上 `/publish` 作为发布接口。

## 发布第一篇文章

下面的请求会将文章写入内容目录下的 `guides/first-post.md`。先把请求地址和 Bearer 后的值替换为你的发布接口和发布密钥。

```sh
curl "https://my-blog-publisher.example.workers.dev/publish" \
  -H "Authorization: Bearer YOUR_PUBLISH_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary '{
    "posts": [
      {
        "path": "guides/first-post.md",
        "content": "---\nslug: first-post\ntitle: First post\n---\n\nHello world.\n"
      }
    ]
  }'
```

批量发布时，在 `posts` 中添加多篇稿件。每项的 `path` 是相对于 `CONTENT_DIRECTORY` 的文件路径，支持 `.md` 和 `.mdx`。使用 `/` 分隔目录。`content` 是完整的 Markdown 成稿，开头的 YAML frontmatter 必须包含非空字符串 `slug`。博客需要的其他属性随成稿原样写入。

| 发布情况 | 结果 |
| --- | --- |
| 新 `slug` | 在指定路径创建稿件，返回 `created` |
| 同一 `slug`，路径或内容有变化 | 更新稿件，返回 `updated`。路径变化时在同一个 commit 中写入新文件并删除原文件 |
| 同一 `slug`，路径和内容相同 | 返回 `unchanged` |

响应按请求顺序返回每篇稿件的 `slug`、`path` 和 `status`。有变化的稿件共享同一个 `commitUrl`。如果整批都没有变化，GitHub 不会生成新的 commit。

请求失败时，响应中的 `error` 会给出原因。收到 HTTP 400 时，检查稿件字段，以及同一批次内是否存在重复的路径或 `slug`。收到 HTTP 401 时，检查发布密钥。收到 HTTP 409 时，根据错误提示检查目标路径占用或分支是否在发布期间发生变更。

## 从 Obsidian 发布到 Firefly

1. 将 [QuickAdd 示例脚本](examples/quickadd/publish-posts-worker.js) 保存到 Obsidian 库，并在 QuickAdd 的宏中将它添加为 User Script。
2. 在脚本设置中填写 **发布接口**和**发布密钥**。接口地址应以 `/publish` 结尾。
3. 给要发布的笔记添加以下属性，再运行宏。脚本的默认入口会批量发布标记为 `blog: true` 的笔记。需要只发布当前笔记时，在 QuickAdd 中选择脚本的 `publishCurrentNote` 入口。

```yaml
---
blog: true
blog_title: 第一篇文章
blog_category: 随笔
blog_slug: first-post
blog_published: "2026-12-17"
update_time: "2026-12-18 09:30:00"
---
```

示例脚本将这些属性转换为 Firefly 的 frontmatter，并生成 `随笔/第一篇文章.md` 作为发布路径。

`update_time` 是可选的笔记更新时间。脚本取其中的日期，日期有效且晚于 `blog_published` 时才写入 Firefly 的 `updated`。上例生成 `updated: 2026-12-18`，重复发布同一份笔记会保留该日期。
