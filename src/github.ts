import { Buffer } from "node:buffer";
import type { MarkdownFile } from "./sync-post-content";

const api = "https://api.github.com";

type GitHubTarget = {
	repository: string;
	branch: string;
	directory: string;
	token: string;
};
type TreeEntry = { path: string; type: string; sha: string };
type RepositorySnapshot = {
	headOid: string;
	posts: MarkdownFile[];
	paths: ReadonlySet<string>;
};

export class BranchConflictError extends Error {}

export async function readGitHubPosts({
	repository,
	branch,
	directory,
	token,
}: GitHubTarget): Promise<RepositorySnapshot> {
	const [owner, name] = repository.split("/");
	const data = await graphql<{
		repository: {
			ref: { target: { oid: string; tree: { oid: string } } } | null;
		} | null;
	}>(
		token,
		`query ReadHead($owner: String!, $name: String!, $ref: String!) {
			repository(owner: $owner, name: $name) {
				ref(qualifiedName: $ref) {
					target { ... on Commit { oid tree { oid } } }
				}
			}
		}`,
		{ owner, name, ref: `refs/heads/${branch}` },
	);
	const head = data.repository?.ref?.target;
	if (!head) throw new Error(`GitHub did not return the head of ${branch}.`);
	const listing = await github<{ tree: TreeEntry[]; truncated: boolean }>(
		token,
		`/repos/${repository}/git/trees/${head.tree.oid}?recursive=1`,
	);
	if (listing.truncated) throw new Error("GitHub returned an incomplete tree.");
	const entries = listing.tree.filter(
		(entry) =>
			entry.type === "blob" &&
			entry.path.startsWith(`${directory}/`) &&
			/\.mdx?$/.test(entry.path),
	);
	return {
		headOid: head.oid,
		posts: await readPostBlobs(repository, token, entries),
		paths: new Set(listing.tree.map(({ path }) => path)),
	};
}

async function readPostBlobs(
	repository: string,
	token: string,
	entries: readonly TreeEntry[],
): Promise<MarkdownFile[]> {
	if (!entries.length) return [];
	const [owner, name] = repository.split("/");
	// 用 tree 里的 blob OID 批量读取正文，整次比较都基于同一个提交。
	const fields = entries.map(
		({ sha }, index) =>
			`post${index}: object(oid: ${JSON.stringify(sha)}) { ... on Blob { text isTruncated } }`,
	);
	const { repository: blobs } = await graphql<{
		repository: Record<
			string,
			{ text: string | null; isTruncated: boolean } | null
		> | null;
	}>(
		token,
		`query ReadPosts($owner: String!, $name: String!) {
			repository(owner: $owner, name: $name) { ${fields.join("\n")} }
		}`,
		{ owner, name },
	);
	if (!blobs) throw new Error("GitHub did not return the repository.");
	return entries.map(({ path }, index) => {
		const blob = blobs[`post${index}`];
		if (!blob || blob.text === null || blob.isTruncated) {
			throw new Error(`GitHub did not return the complete post: ${path}`);
		}
		return { path, content: blob.text };
	});
}

export async function commitGitHubPosts(
	{ repository, branch, token }: GitHubTarget,
	expectedHeadOid: string,
	additions: readonly MarkdownFile[],
	deletions: readonly string[],
): Promise<string | undefined> {
	if (!additions.length) return;

	const { createCommitOnBranch } = await graphql<{
		createCommitOnBranch: { commit: { url: string } | null } | null;
	}>(
		token,
		`mutation PublishPosts($input: CreateCommitOnBranchInput!) {
			createCommitOnBranch(input: $input) { commit { url } }
		}`,
		{
			input: {
				branch: { repositoryNameWithOwner: repository, branchName: branch },
				// 用读取时的分支头作为提交前提，避免覆盖并发发布。
				expectedHeadOid,
				message: { headline: "feat(post): publish posts" },
				fileChanges: {
					additions: additions.map(({ path, content }) => ({
						path,
						contents: Buffer.from(content, "utf8").toString("base64"),
					})),
					deletions: deletions.map((path) => ({ path })),
				},
			},
		},
	);
	const commit = createCommitOnBranch?.commit;
	if (!commit) throw new Error("GitHub did not return the publication commit.");
	return commit.url;
}

async function graphql<T>(
	token: string,
	query: string,
	variables: Record<string, unknown>,
): Promise<T> {
	const { data, errors } = await github<{
		data?: T | null;
		errors?: { message: string; type?: string; path?: (string | number)[] }[];
	}>(token, "/graphql", "POST", { query, variables });
	const error = errors?.[0];
	if (
		error?.type === "STALE_DATA" &&
		error.path?.[0] === "createCommitOnBranch"
	) {
		throw new BranchConflictError(error.message);
	}
	if (error) throw new Error(error.message);
	if (!data) throw new Error("GitHub did not return GraphQL data.");
	return data;
}

async function github<T>(
	token: string,
	endpoint: string,
	method = "GET",
	body?: unknown,
): Promise<T> {
	const response = await fetch(`${api}${endpoint}`, {
		method,
		headers: {
			Accept: "application/vnd.github+json",
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			"User-Agent": "Firefly-Publisher",
			"X-GitHub-Api-Version": "2026-03-10",
		},
		body: JSON.stringify(body),
	});
	if (!response.ok) {
		const details = response.headers
			.get("Content-Type")
			?.includes("application/json")
			? ((await response.json()) as { message?: string })
			: null;
		throw new Error(
			`GitHub ${response.status}: ${details?.message ?? response.statusText}`,
		);
	}
	return (await response.json()) as T;
}
