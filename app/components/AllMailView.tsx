import { Button, Tooltip } from "@cloudflare/kumo";
import {
	ArrowRightIcon,
	CaretDownIcon,
	CaretRightIcon,
	EyeIcon,
	EyeSlashIcon,
	TrayIcon,
} from "@phosphor-icons/react";
import { Link as RouterLink, useNavigate } from "react-router";
import { formatListDate } from "shared/dates";
import { Folders } from "shared/folders";
import { usePersistentState } from "~/hooks/usePersistentState";
import { getSnippetText } from "~/lib/utils";
import { useEmails, useMarkThreadRead, useUpdateEmail } from "~/queries/emails";
import type { Email } from "~/types";

const EMAILS_PER_MAILBOX = 10;
const HIDDEN_MAILBOXES_KEY = "all-mail:hidden-mailboxes";
const INBOX_PARAMS = {
	folder: Folders.INBOX,
	page: "1",
	limit: String(EMAILS_PER_MAILBOX),
};

export interface MailboxAccount {
	id: string;
	email: string;
	name: string;
}

function hasUnread(email: Email): boolean {
	return email.thread_unread_count !== undefined
		? email.thread_unread_count > 0
		: !email.read;
}

function formatParticipants(email: Email): string {
	if (!email.participants) return email.sender.split("@")[0];
	const names = [
		...new Set(email.participants.split(",").map((p) => p.trim().split("@")[0])),
	];
	if (names.length <= 3) return names.join(", ");
	return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
}

function MailboxAvatar({ name }: { name: string }) {
	return (
		<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-kumo-fill text-xs font-bold text-kumo-default">
			{name.charAt(0).toUpperCase()}
		</div>
	);
}

function EmailRow({
	email,
	mailboxId,
}: {
	email: Email;
	mailboxId: string;
}) {
	const navigate = useNavigate();
	const updateEmail = useUpdateEmail();
	const markThreadRead = useMarkThreadRead();
	const unread = hasUnread(email);
	const snippet = getSnippetText(email.snippet);

	const open = () => {
		if (unread) {
			if (email.thread_id && (email.thread_count ?? 1) > 1) {
				markThreadRead.mutate({ mailboxId, threadId: email.thread_id });
			} else {
				updateEmail.mutate({ mailboxId, id: email.id, data: { read: true } });
			}
		}
		navigate(
			`/mailbox/${mailboxId}/emails/${Folders.INBOX}?email=${encodeURIComponent(email.id)}`,
		);
	};

	return (
		<div
			role="button"
			tabIndex={0}
			onClick={open}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					open();
				}
			}}
			className="flex items-center gap-3 border-t border-kumo-line px-4 py-2.5 cursor-pointer transition-colors hover:bg-kumo-tint"
		>
			<div className="w-2.5 shrink-0 flex justify-center">
				{unread && <div className="h-2 w-2 rounded-full bg-kumo-brand" />}
			</div>
			<div className="min-w-0 flex-1">
				<div className="flex items-center gap-2">
					<span
						className={`truncate text-sm ${unread ? "font-semibold text-kumo-default" : "text-kumo-strong"}`}
					>
						{formatParticipants(email)}
					</span>
					{(email.thread_count ?? 1) > 1 && (
						<span className="shrink-0 text-xs text-kumo-subtle bg-kumo-fill rounded-full px-1.5 py-0.5 font-medium">
							{email.thread_count}
						</span>
					)}
					<span className="text-xs text-kumo-subtle shrink-0 ml-auto">
						{formatListDate(email.date)}
					</span>
				</div>
				<div className="truncate text-sm mt-0.5">
					<span className={unread ? "font-medium text-kumo-default" : "text-kumo-subtle"}>
						{email.subject}
					</span>
					{snippet && (
						<span className="text-kumo-subtle"> &mdash; {snippet}</span>
					)}
				</div>
			</div>
		</div>
	);
}

function MailboxGroup({
	account,
	onHide,
}: {
	account: MailboxAccount;
	onHide: () => void;
}) {
	const { data, isLoading } = useEmails(account.id, INBOX_PARAMS, {
		refetchInterval: 30_000,
	});
	const emails = data?.emails ?? [];
	const totalCount = data?.totalCount ?? 0;
	const unreadCount = emails.filter(hasUnread).length;
	const inboxPath = `/mailbox/${account.id}/emails/${Folders.INBOX}`;

	return (
		<section className="rounded-xl border border-kumo-line bg-kumo-base overflow-hidden">
			<header className="flex items-center gap-3 px-4 py-3">
				<MailboxAvatar name={account.name} />
				<RouterLink to={inboxPath} className="min-w-0 flex-1 no-underline">
					<div className="flex items-center gap-2">
						<span className="text-sm font-semibold text-kumo-default truncate">
							{account.name}
						</span>
						{unreadCount > 0 && (
							<span className="shrink-0 text-xs font-medium text-kumo-inverse bg-kumo-brand rounded-full px-1.5 py-0.5">
								{unreadCount}
							</span>
						)}
					</div>
					<div className="text-xs text-kumo-subtle truncate">{account.email}</div>
				</RouterLink>
				<Tooltip content="Hide from All mail" side="bottom" asChild>
					<Button
						variant="ghost"
						shape="square"
						size="sm"
						icon={<EyeSlashIcon size={16} />}
						onClick={onHide}
						aria-label={`Hide ${account.email} from All mail`}
					/>
				</Tooltip>
			</header>

			{isLoading ? (
				<div className="animate-pulse border-t border-kumo-line px-4 py-3 space-y-2">
					<div className="h-3 w-1/3 rounded bg-kumo-fill" />
					<div className="h-2.5 w-3/4 rounded bg-kumo-fill" />
				</div>
			) : emails.length === 0 ? (
				<div className="flex items-center gap-2 border-t border-kumo-line px-4 py-3 text-sm text-kumo-subtle">
					<TrayIcon size={16} />
					Inbox is empty
				</div>
			) : (
				<>
					{emails.map((email) => (
						<EmailRow key={email.id} email={email} mailboxId={account.id} />
					))}
					{totalCount > emails.length && (
						<RouterLink
							to={inboxPath}
							className="flex items-center justify-center gap-1.5 border-t border-kumo-line px-4 py-2 text-xs font-medium text-kumo-subtle no-underline hover:bg-kumo-tint hover:text-kumo-default"
						>
							View all {totalCount} conversations
							<ArrowRightIcon size={12} />
						</RouterLink>
					)}
				</>
			)}
		</section>
	);
}

function HiddenMailboxesCard({
	accounts,
	onUnhide,
}: {
	accounts: MailboxAccount[];
	onUnhide: (id: string) => void;
}) {
	const [isExpanded, setIsExpanded] = usePersistentState(
		"all-mail:hidden-expanded",
		false,
	);

	return (
		<section className="rounded-xl border border-dashed border-kumo-line bg-kumo-base overflow-hidden">
			<button
				type="button"
				onClick={() => setIsExpanded((v) => !v)}
				aria-expanded={isExpanded}
				className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-kumo-subtle bg-transparent border-0 cursor-pointer hover:text-kumo-default"
			>
				{isExpanded ? <CaretDownIcon size={14} /> : <CaretRightIcon size={14} />}
				<EyeSlashIcon size={16} />
				Hidden mailboxes ({accounts.length})
			</button>
			{isExpanded &&
				accounts.map((account) => (
					<div
						key={account.id}
						className="flex items-center gap-3 border-t border-kumo-line px-4 py-2.5"
					>
						<MailboxAvatar name={account.name} />
						<div className="min-w-0 flex-1">
							<div className="text-sm font-medium text-kumo-default truncate">
								{account.name}
							</div>
							<div className="text-xs text-kumo-subtle truncate">
								{account.email}
							</div>
						</div>
						<Tooltip content="Show in All mail" side="bottom" asChild>
							<Button
								variant="ghost"
								shape="square"
								size="sm"
								icon={<EyeIcon size={16} />}
								onClick={() => onUnhide(account.id)}
								aria-label={`Show ${account.email} in All mail`}
							/>
						</Tooltip>
					</div>
				))}
		</section>
	);
}

export default function AllMailView({ accounts }: { accounts: MailboxAccount[] }) {
	const [hiddenIds, setHiddenIds] = usePersistentState<string[]>(
		HIDDEN_MAILBOXES_KEY,
		[],
	);
	const hidden = new Set(hiddenIds);
	const visibleAccounts = accounts.filter((a) => !hidden.has(a.id));
	const hiddenAccounts = accounts.filter((a) => hidden.has(a.id));

	const hide = (id: string) =>
		setHiddenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
	const unhide = (id: string) =>
		setHiddenIds((prev) => prev.filter((h) => h !== id));

	return (
		<div className="space-y-4">
			{visibleAccounts.length === 0 && (
				<div className="rounded-xl border border-kumo-line bg-kumo-base px-6 py-10 text-center text-sm text-kumo-subtle">
					All mailboxes are hidden. Unhide one below.
				</div>
			)}
			{visibleAccounts.map((account) => (
				<MailboxGroup
					key={account.id}
					account={account}
					onHide={() => hide(account.id)}
				/>
			))}
			{hiddenAccounts.length > 0 && (
				<HiddenMailboxesCard accounts={hiddenAccounts} onUnhide={unhide} />
			)}
		</div>
	);
}
