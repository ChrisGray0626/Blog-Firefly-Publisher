module.exports = {
	entry: publishBlogNotes,
	publishCurrentNote,
	settings: {
		name: "发布博客文章（Worker）",
		options: {
			发布接口: { type: "text", placeholder: "https://.../publish" },
			发布密钥: { type: "secret", id: "firefly-publish-token" },
		},
	},
};

async function publishBlogNotes(context, settings) {
	const { app, obsidian } = context;
	const files = app.vault
		.getMarkdownFiles()
		.sort((a, b) => a.path.localeCompare(b.path));
	const notes = [];
	for (const file of files) {
		if (file.path.split("/").some((segment) => segment.startsWith(".")))
			continue;
		const note = await readNoteForPublishing(context, file);
		if (note) notes.push(note);
	}
	if (!notes.length) {
		new obsidian.Notice("没有标记为 blog: true 的笔记。");
		return;
	}
	await publishNotes(context, settings, notes);
}

async function publishCurrentNote(context, settings) {
	const { app } = context;
	const file = app.workspace.getActiveFile();
	if (file?.extension !== "md") {
		throw new Error("请先打开要发布的 Markdown 笔记。");
	}
	const note = await readNoteForPublishing(context, file);
	if (!note) {
		throw new Error("请先在当前笔记中设置 blog: true。");
	}
	await publishNotes(context, settings, [note]);
}

async function readNoteForPublishing({ app, obsidian }, file) {
	const active = app.workspace.activeEditor;
	const editor = active?.file?.path === file.path ? active.editor : undefined;
	const text = editor ? editor.getValue() : await app.vault.read(file);
	const info = obsidian.getFrontMatterInfo(text);
	if (!info.exists) return;

	try {
		const properties = obsidian.parseYaml(info.frontmatter);
		if (properties?.blog !== true) return;

		const title = properties.blog_title?.trim();
		const category = properties.blog_category?.trim();
		const slug = properties.blog_slug?.trim();
		const published = properties.blog_published instanceof Date
			? properties.blog_published.toISOString().slice(0, 10)
			: properties.blog_published?.trim();
		if (!title || !category || !slug || !published) {
			throw new Error("请填写 blog_title、blog_category、blog_slug 和 blog_published。");
		}

		const updated = readUpdateDate(properties.update_time);
		const frontmatter = obsidian.stringifyYaml({
			title,
			published,
			...(updated && updated > published ? { updated } : {}),
			description: properties.blog_description?.trim() ?? "",
			category,
			series: properties.blog_series?.trim() ?? "",
			slug,
			image: properties.blog_image?.trim() ?? "",
			tags: properties.tags ?? [],
		});
		return {
			path: `${category}/${title}.md`,
			content: `---\n${frontmatter.trimEnd()}\n---\n${text.slice(info.contentStart)}`,
			title,
		};
	} catch (error) {
		throw new Error(`无法生成发布稿（${file.path}）\n${error.message}`, {
			cause: error,
		});
	}
}

function readUpdateDate(value) {
	if (value instanceof Date) return value.toJSON()?.slice(0, 10);
	if (typeof value !== "string") return;

	const date = value.trim().match(/^\d{4}-\d{2}-\d{2}(?=$|[ T])/)?.[0];
	if (date && new Date(`${date}T00:00:00Z`).toJSON()?.slice(0, 10) === date) {
		return date;
	}
}

async function publishNotes(context, settings, notes) {
	const { obsidian } = context;
	const url = settings.发布接口?.trim();
	const token = settings.发布密钥?.trim();
	if (!url || !token) throw new Error("请先配置 Worker 发布接口和发布密钥。");

	const progress = new obsidian.Notice(
		`正在发布 ${notes.length} 篇笔记…`,
		0,
	);
	let posts;
	try {
		const response = await obsidian.requestUrl({
			url,
			method: "POST",
			headers: { Authorization: `Bearer ${token}` },
			contentType: "application/json",
			body: JSON.stringify({ posts: notes.map(({ path, content }) => ({ path, content })) }),
			throw: false,
		});
		if (response.status !== 200) {
			const error = response.headers["content-type"]?.includes(
				"application/json",
			)
				? response.json.error
				: undefined;
			const message = `发布失败（HTTP ${response.status}）`;
			throw new Error(error ? `${message}\n${error}` : message);
		}
		posts = response.json.posts.map((post, index) => ({
			...post,
			title: notes[index].title,
		}));
	} finally {
		progress.hide();
	}

	await showPublishResult(context, posts);
}

function showPublishResult({ app, obsidian }, posts) {
	const labels = { created: "新增", updated: "改动", unchanged: "无变化" };
	const modal = new obsidian.Modal(app);
	modal.titleEl.textContent = `已处理 ${posts.length} 篇文章`;

	const content = modal.contentEl.createDiv({ cls: "markdown-rendered" });
	if (posts.length === 1) {
		const [{ title, status }] = posts;
		content.createEl("p", { text: `${title}（${labels[status]}）` });
	} else {
		const table = content.createEl("table");
		const header = table.createEl("thead").createEl("tr");
		header.createEl("th", { text: "文章", attr: { scope: "col" } });
		header.createEl("th", { text: "状态", attr: { scope: "col" } });
		const body = table.createEl("tbody");
		for (const { title, status } of posts) {
			const row = body.createEl("tr");
			row.createEl("td", { text: title });
			row.createEl("td", { text: labels[status] });
		}
	}

	// Worker 为整批改动返回同一个 GitHub 提交链接。
	const commitUrl = posts.find((post) => post.commitUrl)?.commitUrl;
	if (commitUrl?.startsWith("https://github.com/")) {
		content.createEl("p").createEl("a", {
			text: "查看 GitHub 提交",
			href: commitUrl,
			attr: { target: "_blank", rel: "noopener" },
		});
	}

	const footer = modal.contentEl.createDiv({ cls: "modal-button-container" });
	footer.createEl("button", { text: "关闭" })
		.addEventListener("click", () => modal.close());
	return new Promise((resolve) => {
		modal.onClose = resolve;
		modal.open();
	});
}
