import matter from "gray-matter";
import { z } from "zod";

const submissionsSchema = z.object({
	posts: z
		.array(z.object({ path: z.string(), content: z.string() }))
		.min(1),
});

export type MarkdownFile = { path: string; content: string };
type Submission = MarkdownFile & { slug: string };
type PublishResult = {
	slug: string;
	path: string;
	status: "created" | "updated" | "unchanged";
};

export class PathConflictError extends Error {}

export function readSubmissions(input: unknown, directory: string): Submission[] {
	const { posts } = submissionsSchema.parse(input);
	const paths = new Set<string>();
	const slugs = new Set<string>();
	return posts.map(({ path, content }) => {
		if (
			!/\.mdx?$/.test(path) ||
			/[\\\x00-\x1f\x7f]/.test(path) ||
			path.split("/").some((segment) => !segment || segment.startsWith("."))
		) {
			throw new Error(`Invalid Markdown path: ${path}`);
		}

		const slug = readSlug(content);
		if (!slug) throw new Error(`${path} must have a slug in its YAML frontmatter.`);
		if (paths.has(path)) throw new Error(`Duplicate path: ${path}`);
		if (slugs.has(slug)) throw new Error(`Duplicate slug: ${slug}`);
		paths.add(path);
		slugs.add(slug);
		return { path: `${directory}/${path}`, content, slug };
	});
}

export function planPostChanges(
	submissions: readonly Submission[],
	existingFiles: readonly MarkdownFile[],
	existingPaths: ReadonlySet<string>,
) {
	const existingBySlug = new Map<string, MarkdownFile>();
	for (const file of existingFiles) {
		const slug = readSlug(file.content);
		if (!slug) continue;
		if (existingBySlug.has(slug)) {
			throw new PathConflictError(`Duplicate slug in repository: ${slug}`);
		}
		existingBySlug.set(slug, file);
	}

	const additions: MarkdownFile[] = [];
	const deletions: string[] = [];
	const posts = submissions.map<PublishResult>(({ slug, path, content }) => {
		const existing = existingBySlug.get(slug);
		if (existing?.path === path && existing.content === content) {
			return { slug, path, status: "unchanged" };
		}
		if (existing?.path !== path && existingPaths.has(path)) {
			throw new PathConflictError(`Path already exists: ${path}`);
		}
		if (existing && existing.path !== path) deletions.push(existing.path);
		additions.push({ path, content });
		return { slug, path, status: existing ? "updated" : "created" };
	});

	return { posts, additions, deletions };
}

function readSlug(content: string): string | undefined {
	// Only a plain YAML opening delimiter selects the parser.
	if (!/^\uFEFF?---\r?\n/.test(content)) return;
	const { slug } = matter(content, { language: "yaml" }).data;
	return typeof slug === "string" ? slug.trim() || undefined : undefined;
}
