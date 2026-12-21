import { env } from "cloudflare:workers";
import { reset } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Folders } from "../shared/folders";
import { decodeHtmlEntities, stripHtmlToText } from "../shared/html";
import { verifyDraft } from "../workers/lib/ai";
import { buildQuotedReplyBlock, getMailboxStub } from "../workers/lib/email-helpers";
import {
	toolDraftReply,
	toolSendEmail,
	toolSendReply,
	toolUpdateDraft,
} from "../workers/lib/tools";
import type { Env } from "../workers/types";

const mailboxAddress = "hello@example.com";
const workerEnv = env as Env;

interface SentPayload {
	from: string | { email: string; name: string };
	to: string | string[];
	subject: string;
	html?: string;
	text?: string;
	headers?: Record<string, string>;
}

async function seedMailbox(mailbox = mailboxAddress) {
	await workerEnv.BUCKET.put(
		`mailboxes/${mailbox}.json`,
		JSON.stringify({ fromName: "Support" }),
	);
	const stub = getMailboxStub(workerEnv, mailbox);
	await stub.getFolders();
	return stub;
}

function makeTestEnv(options?: {
	sent?: SentPayload[];
	aiRun?: ReturnType<typeof vi.fn>;
}): Env {
	const sent = options?.sent ?? [];
	const aiRun =
		options?.aiRun ??
		vi.fn(async () => ({
			response:
				"I've reviewed the email and found no system artifacts. Here is the email text returned exactly as-is:\n\nMUTATED",
		}));

	return {
		...workerEnv,
		AI: { run: aiRun } as unknown as Ai,
		EMAIL: {
			send: async (message: SentPayload) => {
				sent.push(message);
				return { messageId: "<sent-msg-1@example.com>" };
			},
		},
	} as unknown as Env;
}

describe("HTML stripping and entity decoding", () => {
	it("decodes named, decimal, and hex HTML entities in a single pass without double-decoding", () => {
		expect(
			decodeHtmlEntities(
				"I&#39;ve &amp; &quot;quoted&quot; &lt;tag&gt; &apos;ok&apos; &#x27;hex&#x27; &amp;lt;literal&amp;gt; &#x1F600;",
			),
		).toBe(`I've & "quoted" <tag> 'ok' 'hex' &lt;literal&gt; 😀`);
	});

	it("preserves paragraph, list, and Gmail div line breaks while stripping inline tags cleanly", () => {
		const html = [
			"<style>.x { color: red; }</style>",
			"<p>Hi there,</p>",
			"<p>Can you pick up <b>Friday</b>?</p>",
			"<ol>\n  <li>First step</li>\n  <li>Second step</li>\n</ol>",
			'<div dir="ltr">Gmail line one<div><br></div><div>I&#39;ve checked &quot;settings&quot;.</div><div>Line two.</div></div>',
		].join("");

		expect(stripHtmlToText(html)).toBe(
			[
				"Hi there,",
				"",
				"Can you pick up Friday?",
				"",
				"First step",
				"Second step",
				"",
				"Gmail line one",
				"",
				'I\'ve checked "settings".',
				"Line two.",
			].join("\n"),
		);
	});

	it("preserves plain-text line breaks when input has no HTML tags", () => {
		const plain = "Hi Oz,\r\n\r\nLine one.\r\nLine two.\r\n\r\nThanks!";
		expect(stripHtmlToText(plain)).toBe("Hi Oz,\n\nLine one.\nLine two.\n\nThanks!");
	});
});

describe("buildQuotedReplyBlock", () => {
	it("decodes existing HTML entities before re-escaping and preserves paragraph/line breaks", () => {
		const originalHtml = [
			"<p>Hi Oz,</p>",
			"<p>I&#39;ve tried &quot;auto-forward&quot; with &lt;support@example.com&gt; &amp; it didn&#x27;t work.&nbsp;Any ideas?</p>",
			"<ol><li>Step one</li><li>Step two</li></ol>",
			"<blockquote>Earlier note<br>Second quoted line</blockquote>",
		].join("");

		const quoted = buildQuotedReplyBlock({
			date: "2026-04-01T10:00:00.000Z",
			sender: "Customer <customer@external.test>",
			body: originalHtml,
		});

		// Must NOT double-escape entities
		expect(quoted).not.toContain("&amp;#39;");
		expect(quoted).not.toContain("&amp;quot;");
		expect(quoted).not.toContain("&amp;lt;");
		expect(quoted).not.toContain("&amp;gt;");
		expect(quoted).not.toContain("&amp;amp;");

		// Entities should be escaped exactly once for safe HTML rendering
		expect(quoted).toContain(
			"Hi Oz,<br><br>I&#39;ve tried &quot;auto-forward&quot; with &lt;support@example.com&gt; &amp; it didn&#39;t work. Any ideas?<br><br>Step one<br>Step two<br><br>Earlier note<br>Second quoted line",
		);
		expect(quoted).toContain("Customer &lt;customer@external.test&gt;");
	});

	it("neutralizes XSS payloads while preserving literal encoded angle brackets safely", () => {
		const maliciousHtml =
			'<p>Hello <script>alert("xss")</script><img src=x onerror="alert(1)">world &lt;script&gt;alert(2)&lt;/script&gt;</p>';

		const quoted = buildQuotedReplyBlock({
			date: "2026-04-01T10:00:00.000Z",
			sender: '<script>evil()</script> <a@b.test>',
			body: maliciousHtml,
		});

		expect(quoted).not.toContain("<script>");
		expect(quoted).not.toContain("<img");
		expect(quoted).not.toContain("onerror=");
		expect(quoted).toContain("Hello world &lt;script&gt;alert(2)&lt;/script&gt;");
		expect(quoted).toContain("&lt;script&gt;evil()&lt;/script&gt;");
	});
});

describe("MCP / direct send and draft tools", () => {
	afterEach(async () => {
		await reset();
	});

	it("toolSendReply sends exact HTML verbatim without invoking AI verification and quotes cleanly", async () => {
		const stub = await seedMailbox();
		const originalId = "orig-1";
		await stub.createEmail(
			Folders.INBOX,
			{
				id: originalId,
				subject: "Forwarding setup",
				sender: "customer@external.test",
				recipient: mailboxAddress,
				date: "2026-04-01T10:00:00.000Z",
				body: '<div dir="ltr">Hi Oz,<div><br></div><div>I&#39;ve got a question about &quot;rules&quot; &amp; &lt;filters&gt;.</div><div>Second line here.</div></div>',
				in_reply_to: null,
				email_references: null,
				thread_id: "thread-1",
				message_id: "orig-msg-1@external.test",
			},
			[],
		);

		const sent: SentPayload[] = [];
		const aiRun = vi.fn();
		const testEnv = makeTestEnv({ sent, aiRun });

		const replyHtml =
			"<p>Hi there,</p><p>Try these steps:</p><ol><li>Open <strong>Settings</strong></li><li>Enable forwarding</li></ol><p>Best,<br>Oz</p>";

		const result = await toolSendReply(testEnv, mailboxAddress, {
			originalEmailId: originalId,
			to: "customer@external.test",
			subject: "Re: Forwarding setup",
			bodyHtml: replyHtml,
		});

		expect(result).toMatchObject({ status: "sent" });
		expect(aiRun).not.toHaveBeenCalled();
		expect(sent).toHaveLength(1);
		expect(sent[0].html?.startsWith(replyHtml)).toBe(true);
		expect(sent[0].html).not.toContain("I've reviewed the email");
		expect(sent[0].html).not.toContain("&amp;#39;");
		expect(sent[0].html).toContain(
			"Hi Oz,<br><br>I&#39;ve got a question about &quot;rules&quot; &amp; &lt;filters&gt;.<br>Second line here.",
		);

		// Verify the stored Sent copy matches what was actually sent
		const sentId = "messageId" in result ? result.messageId : "";
		const stored = (await stub.getEmail(sentId)) as { body: string } | null;
		expect(stored?.body).toBe(sent[0].html);
	});

	it("toolSendEmail sends exact HTML verbatim without invoking AI verification", async () => {
		const stub = await seedMailbox();
		const sent: SentPayload[] = [];
		const aiRun = vi.fn();
		const testEnv = makeTestEnv({ sent, aiRun });

		const bodyHtml =
			"<p>Welcome aboard!</p><ol><li>First item</li><li>Second item</li></ol>";

		const result = await toolSendEmail(testEnv, mailboxAddress, {
			to: "customer@external.test",
			subject: "Welcome",
			bodyHtml,
		});

		expect(result).toMatchObject({ status: "sent" });
		expect(aiRun).not.toHaveBeenCalled();
		expect(sent).toHaveLength(1);
		expect(sent[0].html).toBe(bodyHtml);

		const sentId = "messageId" in result ? result.messageId : "";
		const stored = (await stub.getEmail(sentId)) as { body: string } | null;
		expect(stored?.body).toBe(bodyHtml);
	});

	it("toolDraftReply (without runVerifyDraft) and toolUpdateDraft preserve HTML verbatim without AI", async () => {
		const stub = await seedMailbox();
		const originalId = "orig-2";
		await stub.createEmail(
			Folders.INBOX,
			{
				id: originalId,
				subject: "Question",
				sender: "customer@external.test",
				recipient: mailboxAddress,
				date: "2026-04-01T10:00:00.000Z",
				body: "<p>Hello!</p>",
				in_reply_to: null,
				email_references: null,
				thread_id: "thread-2",
				message_id: "orig-msg-2@external.test",
			},
			[],
		);

		const aiRun = vi.fn();
		const testEnv = makeTestEnv({ aiRun });
		const initialHtml = "<p>Draft reply</p><ol><li>Item 1</li><li>Item 2</li></ol>";

		const drafted = await toolDraftReply(testEnv, mailboxAddress, {
			originalEmailId: originalId,
			to: "customer@external.test",
			subject: "Re: Question",
			body: initialHtml,
			isPlainText: false,
		});
		expect(drafted).toMatchObject({ status: "draft_saved" });
		expect(aiRun).not.toHaveBeenCalled();

		const draftId = "draftId" in drafted ? drafted.draftId : "";
		const updatedHtml = "<p>Updated reply</p><ol><li>A</li><li>B</li></ol>";
		const updated = await toolUpdateDraft(testEnv, mailboxAddress, {
			draftId,
			bodyHtml: updatedHtml,
		});

		expect(updated).toMatchObject({ status: "draft_updated" });
		expect(aiRun).not.toHaveBeenCalled();

		const newDraftId = "newDraftId" in updated ? updated.newDraftId : "";
		const stored = (await stub.getEmail(newDraftId)) as { body: string } | null;
		expect(stored?.body).toBe(updatedHtml);
	});
});

describe("verifyDraft safety for autonomous agent drafts", () => {
	it("never prepends wrapper commentary or destroys HTML when the LLM ignores formatting rules", async () => {
		const originalHtml =
			"<p>Hi there,</p><p>Here are the next steps:</p><ol><li>First step</li><li>Second step</li></ol>";
		const ai = {
			run: vi.fn(async () => ({
				response:
					"I've reviewed the email and found no system artifacts. Here is the email text returned exactly as-is:\n\nHi there, Here are the next steps: First step Second step",
			})),
		} as unknown as Ai;

		const result = await verifyDraft(ai, originalHtml);
		expect(result).toBe(originalHtml);
	});

	it("returns body untouched when verdict reports no artifacts", async () => {
		const original = "Hi Alex,\n\nThanks for reaching out. Here is the update.\n\nBest,\nOz";
		const ai = {
			run: vi.fn(async () => ({
				response: JSON.stringify({ hasArtifacts: false, removeLines: [] }),
			})),
		} as unknown as Ai;

		expect(await verifyDraft(ai, original)).toBe(original);
	});

	it("removes only exact artifact lines in plain text without adding or rewriting anything", async () => {
		const draft = [
			"Hi Alex,",
			"",
			"Thanks for reaching out. Everything is live on your account now.",
			"",
			"Best,",
			"Oz",
			"",
			"Draft saved. The operator can review and send from the UI.",
		].join("\n");
		const ai = {
			run: vi.fn(async () => ({
				response: JSON.stringify({
					hasArtifacts: true,
					removeLines: ["Draft saved. The operator can review and send from the UI."],
				}),
			})),
		} as unknown as Ai;

		expect(await verifyDraft(ai, draft)).toBe(
			[
				"Hi Alex,",
				"",
				"Thanks for reaching out. Everything is live on your account now.",
				"",
				"Best,",
				"Oz",
			].join("\n"),
		);
	});

	it("removes artifact blocks in HTML without flattening surrounding <p>/<ol>/<li> markup", async () => {
		const draftHtml =
			"<p>Hi Alex,</p><ol><li>Step one</li><li>Step two</li></ol><p>Draft saved.</p><br><blockquote>Quoted</blockquote>";
		const ai = {
			run: vi.fn(async () => ({
				response: JSON.stringify({
					hasArtifacts: true,
					removeLines: ["Draft saved."],
				}),
			})),
		} as unknown as Ai;

		expect(await verifyDraft(ai, draftHtml)).toBe(
			"<p>Hi Alex,</p><ol><li>Step one</li><li>Step two</li></ol><br><blockquote>Quoted</blockquote>",
		);
	});

	it("falls back to original body when AI throws or tries to remove >50% of content", async () => {
		const draft = "Hi Alex,\n\nThanks for reaching out. Everything is live now.\n\nBest,\nOz";

		const failingAi = {
			run: vi.fn(async () => {
				throw new Error("Workers AI timeout");
			}),
		} as unknown as Ai;
		expect(await verifyDraft(failingAi, draft)).toBe(draft);

		const aggressiveAi = {
			run: vi.fn(async () => ({
				response: JSON.stringify({
					hasArtifacts: true,
					removeLines: [
						"Hi Alex,",
						"Thanks for reaching out. Everything is live now.",
						"Best,",
					],
				}),
			})),
		} as unknown as Ai;
		expect(await verifyDraft(aggressiveAi, draft)).toBe(draft);
	});
});
