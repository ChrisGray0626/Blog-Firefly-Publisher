import {
	BranchConflictError,
	commitGitHubPosts,
	postsDirectory,
	readGitHubPosts,
} from "./github";
import {
	indexPostsBySlug,
	planPostChanges,
	type SyncPost,
} from "./sync-post-content";

type Env = {
	GITHUB_REPOSITORY: string;
	GITHUB_TOKEN: string;
	PUBLISH_TOKEN: string;
};

type PublishResult = {
	slug: string;
	title: string;
	status: "created" | "updated" | "unchanged";
	commitUrl?: string;
};

const publicationDate = new Intl.DateTimeFormat("en", {
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	timeZone: "Asia/Shanghai",
});

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		if (new URL(request.url).pathname !== "/publish") {
			return Response.json({ error: "Route not found." }, { status: 404 });
		}
		if (request.method !== "POST") {
			return Response.json(
				{ error: "Use POST to publish posts." },
				{ status: 405 },
			);
		}
		if (!env.PUBLISH_TOKEN || !env.GITHUB_TOKEN) {
			return Response.json(
				{ error: "Publisher secrets are missing." },
				{ status: 503 },
			);
		}
		if (
			request.headers.get("Authorization") !== `Bearer ${env.PUBLISH_TOKEN}`
		) {
			return Response.json(
				{ error: "Invalid publication token." },
				{ status: 401 },
			);
		}

		let source: Map<string, SyncPost>;
		try {
			source = readSubmissions(await request.json());
		} catch (error) {
			return Response.json({ error: errorMessage(error) }, { status: 400 });
		}

		try {
			return Response.json({ posts: await publish(source, env) });
		} catch (error) {
			return Response.json(
				{ error: errorMessage(error) },
				{ status: error instanceof BranchConflictError ? 409 : 502 },
			);
		}
	},
};

function readSubmissions(input: unknown): Map<string, SyncPost> {
	const { posts } = (input ?? {}) as { posts?: unknown };
	if (!Array.isArray(posts) || !posts.length) {
		throw new Error("Provide a non-empty posts array.");
	}
	const files = posts.map((markdown, index) => {
		const path = `Post ${index + 1}`;
		if (typeof markdown !== "string") {
			throw new Error(`${path} must be Markdown.`);
		}
		return { path, markdown };
	});
	return indexPostsBySlug(files, "source");
}

async function publish(
	source: Map<string, SyncPost>,
	{ GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token }: Env,
): Promise<PublishResult[]> {
	const snapshot = await readGitHubPosts(repository, token);
	const target = indexPostsBySlug(snapshot.posts, "target");
	const { year, month, day } = Object.fromEntries(
		publicationDate
			.formatToParts(new Date())
			.map(({ type, value }) => [type, value]),
	);
	const changes = planPostChanges(
		source,
		target,
		`${year}-${month}-${day}`,
		postsDirectory,
	);
	const commitUrl = await commitGitHubPosts(repository, token, snapshot.headOid, changes);
	const statusBySlug = new Map(changes.map(({ slug, kind }) => [slug, kind]));
	return Array.from(source, ([slug, { frontmatter }]) => {
		const status = statusBySlug.get(slug);
		return {
			slug,
			title: frontmatter.title,
			status: status ?? "unchanged",
			commitUrl: status ? commitUrl : undefined,
		};
	});
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
