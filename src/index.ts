import {
	BranchConflictError,
	commitGitHubPosts,
	readGitHubPosts,
} from "./github";
import {
	PathConflictError,
	planPostChanges,
	readSubmissions,
} from "./sync-post-content";

type Env = {
	GITHUB_REPOSITORY: string;
	GITHUB_BRANCH: string;
	CONTENT_DIRECTORY: string;
	GITHUB_TOKEN: string;
	PUBLISH_TOKEN: string;
};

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

		const {
			GITHUB_REPOSITORY: repository,
			GITHUB_BRANCH: branch,
			CONTENT_DIRECTORY: directory,
			GITHUB_TOKEN: token,
			PUBLISH_TOKEN: publishToken,
		} = env;
		if (!repository || !branch || !directory || !token || !publishToken) {
			return Response.json(
				{ error: "Publisher configuration is incomplete." },
				{ status: 503 },
			);
		}
		if (request.headers.get("Authorization") !== `Bearer ${publishToken}`) {
			return Response.json(
				{ error: "Invalid publication token." },
				{ status: 401 },
			);
		}

		let submissions: ReturnType<typeof readSubmissions>;
		try {
			submissions = readSubmissions(await request.json(), directory);
		} catch (error) {
			return Response.json({ error: errorMessage(error) }, { status: 400 });
		}

		try {
			const target = { repository, branch, directory, token };
			const snapshot = await readGitHubPosts(target);
			const { posts, additions, deletions } = planPostChanges(
				submissions,
				snapshot.posts,
				snapshot.paths,
			);
			const commitUrl = await commitGitHubPosts(
				target,
				snapshot.headOid,
				additions,
				deletions,
			);
			return Response.json({
				posts: posts.map(({ path, ...post }) => ({
					...post,
					path: path.slice(directory.length + 1),
					commitUrl: post.status === "unchanged" ? undefined : commitUrl,
				})),
			});
		} catch (error) {
			const conflict =
				error instanceof BranchConflictError || error instanceof PathConflictError;
			return Response.json(
				{ error: errorMessage(error) },
				{ status: conflict ? 409 : 502 },
			);
		}
	},
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
