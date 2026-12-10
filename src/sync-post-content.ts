import { isDeepStrictEqual } from "node:util";
import matter from "gray-matter";
import { z } from "zod";

const textSchema = z.string().trim().min(1);

const publishedSchema = z
	.union([z.date(), z.string().trim()])
	.transform((value) =>
		value instanceof Date ? value.toISOString().slice(0, 10) : value,
	)
	.pipe(z.iso.date({ message: "must be a valid YYYY-MM-DD date" }));

const optionalTextSchema = z.string().trim().optional().default("");
const tagsSchema = z.array(textSchema);

// 源稿和博客文件都按这组字段比较，updated 只在写入时生成。
const syncFrontmatterSchema = z.object({
	title: textSchema,
	published: publishedSchema,
	description: optionalTextSchema,
	category: textSchema,
	series: optionalTextSchema,
	slug: textSchema,
	image: optionalTextSchema,
	tags: tagsSchema.default([]),
});

// 把 Obsidian 的 blog_* 属性转换成 Firefly 使用的字段名。
const sourceFrontmatterSchema = z
	.object({
		blog_title: textSchema,
		blog_description: optionalTextSchema,
		blog_category: textSchema,
		blog_series: optionalTextSchema,
		blog_published: publishedSchema,
		blog_slug: textSchema,
		blog_image: optionalTextSchema,
		tags: tagsSchema.default([]),
	})
	.transform((data) => ({
		title: data.blog_title,
		published: data.blog_published,
		description: data.blog_description,
		category: data.blog_category,
		series: data.blog_series,
		slug: data.blog_slug,
		image: data.blog_image,
		tags: data.tags,
	}));

export type SyncPost = {
	content: string;
	filePath: string;
	frontmatter: z.output<typeof syncFrontmatterSchema>;
	originalFrontmatter: Record<string, unknown>;
};

export type PostChange = {
	slug: string;
	filePath: string;
	content: string;
	kind: "created" | "updated";
};

export type MarkdownFile = { path: string; markdown: string };

function parsePostMarkdown(
	filePath: string,
	markdown: string,
): ReturnType<typeof matter> {
	try {
		// gray-matter 会按开头的语言标记选择引擎，包括可执行的 JavaScript。
		return matter(markdown, {
			engines: {
				javascript: (): never => {
					throw new Error("Executable frontmatter is not supported.");
				},
			},
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to read post: ${filePath}\n${reason}`, {
			cause: error,
		});
	}
}

export function indexPostsBySlug(
	files: readonly MarkdownFile[],
	side: "source" | "target",
): Map<string, SyncPost> {
	const isSource = side === "source";
	const schema = isSource ? sourceFrontmatterSchema : syncFrontmatterSchema;
	const slugName = isSource ? "blog_slug" : "post slug";
	const postsBySlug = new Map<string, SyncPost>();
	for (const { path: filePath, markdown } of files) {
		const normalized = markdown.replaceAll("\r\n", "\n");
		if (isSource) {
			// gray-matter 把第一行以 --- 开头的行当作结束符，即使后面还有字符。
			const [opening, ...lines] = normalized.split("\n");
			if (
				opening.replace(/^\uFEFF/, "") !== "---" ||
				lines.find((line) => line.startsWith("---")) !== "---"
			) {
				throw new Error(`${filePath} must have YAML frontmatter.`);
			}
		}
		const matterFile = parsePostMarkdown(filePath, normalized);
		if (isSource && matterFile.data.blog !== true) {
			throw new Error(`${filePath} must set blog: true.`);
		}

		const frontmatter = schema.safeParse(matterFile.data);
		if (!frontmatter.success) {
			throw new Error(formatFrontmatterError(filePath, frontmatter.error));
		}

		const { slug } = frontmatter.data;
		const existingPost = postsBySlug.get(slug);
		if (existingPost) {
			throw new Error(
				`Duplicate ${slugName} "${slug}":\n${existingPost.filePath}\n${filePath}`,
			);
		}
		postsBySlug.set(slug, {
			content: matterFile.content,
			filePath,
			frontmatter: frontmatter.data,
			originalFrontmatter: matterFile.data,
		});
	}
	return postsBySlug;
}

export function planPostChanges(
	sourcePostsBySlug: ReadonlyMap<string, SyncPost>,
	targetPostsBySlug: ReadonlyMap<string, SyncPost>,
	currentDate: string,
	postsDirectory: string,
): PostChange[] {
	const slugsByPostPath = new Map<string, string>();
	for (const [slug, post] of targetPostsBySlug) {
		slugsByPostPath.set(post.filePath, slug);
	}

	const changes: PostChange[] = [];
	for (const [slug, post] of sourcePostsBySlug) {
		const existingPost = targetPostsBySlug.get(slug);
		if (existingPost && !hasPostChanged(post, existingPost)) {
			continue;
		}

		// 相同 slug 复用原路径，新文章才用分类和标题生成路径。
		const filePath =
			existingPost?.filePath ?? buildPostFilePath(post, postsDirectory);
		const occupyingSlug = slugsByPostPath.get(filePath);
		if (occupyingSlug && occupyingSlug !== slug) {
			throw new Error(
				`Post path is already used by slug "${occupyingSlug}": ${filePath}`,
			);
		}
		// 把本次计划使用的路径也加入索引，以检查同批来稿之间的冲突。
		slugsByPostPath.set(filePath, slug);

		const frontmatter = {
			// Firefly 独有的属性（如 lang）沿用原值，源稿只覆盖同步字段。
			...existingPost?.originalFrontmatter,
			...post.frontmatter,
			// 首次同步使用发布日期，已有文章的变更使用本次同步日期。
			updated: existingPost ? currentDate : post.frontmatter.published,
		};
		changes.push({
			slug,
			filePath,
			// 以 content 传入正文，避免开头的 --- 被当成 Frontmatter。
			content: matter.stringify({ content: post.content }, frontmatter),
			kind: existingPost ? "updated" : "created",
		});
	}
	return changes;
}

function hasPostChanged(sourcePost: SyncPost, targetPost: SyncPost): boolean {
	// 序列化会补上末尾换行，比较时忽略这一个换行的差异。
	const sourceBody = sourcePost.content.replace(/\n$/, "");
	const targetBody = targetPost.content.replace(/\n$/, "");
	return (
		sourceBody !== targetBody ||
		!isDeepStrictEqual(sourcePost.frontmatter, targetPost.frontmatter)
	);
}

function buildPostFilePath(post: SyncPost, postsDirectory: string): string {
	const { category, title } = post.frontmatter;
	const relativePath = `${category}/${title}.md`;
	if (
		relativePath.split("/").some(
			(segment) =>
				!segment || segment.startsWith(".") || segment.includes("\\"),
		)
	) {
		throw new Error(
			`Invalid post path for ${post.filePath}: ${relativePath}`,
		);
	}
	return `${postsDirectory}/${relativePath}`;
}

function formatFrontmatterError(filePath: string, error: z.ZodError): string {
	const issues = error.issues
		.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
		.join("\n");
	return `Invalid blog frontmatter: ${filePath}\n${issues}`;
}
