import { h } from 'preact';
import { useState } from 'preact/hooks';
import { Trans } from '@lingui/macro';
import { HStack, VStack } from './Stack';
import { Text } from './Text';
import { login, acceptInvite, changePassword } from '../account';
import { alertsService } from '../notifications';

const MIN_PASSWORD = 10;

function Field({ label, ...inputProps }) {
	return (
		<label class="gist-export__row">
			<span>{label}</span>
			<input class="gist-export__input" {...inputProps} />
		</label>
	);
}

function FormError({ message }) {
	if (!message) return null;
	return (
		<p class="gist-export__error" role="alert" data-testid="accountFormError">
			{message}
		</p>
	);
}

// Runs a form submission, showing the server's own message when it fails.
function useSubmit(action) {
	const [error, setError] = useState('');
	const [busy, setBusy] = useState(false);
	const submit = async e => {
		e.preventDefault();
		if (busy) return;
		setError('');
		setBusy(true);
		try {
			await action();
		} catch (err) {
			setError(
				err && err.status
					? err.message
					: "Can't reach the server. Check your connection."
			);
		} finally {
			setBusy(false);
		}
	};
	return { error, setError, busy, submit };
}

/**
 * Login modal body. There is no signup: accounts come from an invite link.
 */
export function LoginForm({ onSignedIn }) {
	const [username, setUsername] = useState('');
	const [password, setPassword] = useState('');
	const { error, busy, submit } = useSubmit(async () => {
		await login(username.trim(), password);
		onSignedIn();
	});
	return (
		<form onSubmit={submit} data-testid="loginForm">
			<VStack gap={2} align="stretch">
				<Text tag="h2" size="4" weight="700">
					<Trans>Log in</Trans>
				</Text>
				<Field
					label={<Trans>Username</Trans>}
					type="text"
					name="username"
					autocomplete="username"
					autocapitalize="none"
					spellcheck={false}
					autoFocus
					value={username}
					onInput={e => setUsername(e.target.value)}
				/>
				<Field
					label={<Trans>Password</Trans>}
					type="password"
					name="password"
					autocomplete="current-password"
					value={password}
					onInput={e => setPassword(e.target.value)}
				/>
				<FormError message={error} />
				<HStack gap={2} justify="flex-end">
					<button
						type="submit"
						class={`btn btn--primary ${busy ? 'is-loading' : ''}`}
						disabled={busy || !username.trim() || !password}
					>
						<Trans>Log in</Trans>
					</button>
				</HStack>
				<Text tag="p" appearance="secondary">
					<Trans>
						Accounts are by invitation. If you forgot your password, ask for a
						reset link.
					</Trans>
				</Text>
			</VStack>
		</form>
	);
}

function NewPasswordFields({ password, confirm, setPassword, setConfirm }) {
	return (
		<>
			<Field
				label={<Trans>New password</Trans>}
				type="password"
				name="new-password"
				autocomplete="new-password"
				minLength={MIN_PASSWORD}
				value={password}
				onInput={e => setPassword(e.target.value)}
			/>
			<Field
				label={<Trans>Repeat password</Trans>}
				type="password"
				name="new-password-repeat"
				autocomplete="new-password"
				value={confirm}
				onInput={e => setConfirm(e.target.value)}
			/>
			<Text appearance="secondary">
				<Trans>At least 10 characters. A password manager is a good idea.</Trans>
			</Text>
		</>
	);
}

function passwordProblem(password, confirm) {
	if (password.length < MIN_PASSWORD) {
		return `Password must be at least ${MIN_PASSWORD} characters.`;
	}
	if (password !== confirm) return "The two passwords don't match.";
	return '';
}

/**
 * Shown when the page is opened through a one-time invite or reset link.
 */
export function InviteForm({ invite, onSignedIn }) {
	const [name, setName] = useState(invite.name || '');
	const [password, setPassword] = useState('');
	const [confirm, setConfirm] = useState('');
	const { error, setError, busy, submit } = useSubmit(async () => {
		const problem = passwordProblem(password, confirm);
		if (problem) {
			setError(problem);
			return;
		}
		await acceptInvite(invite.token, password, name.trim());
		onSignedIn();
	});
	return (
		<form onSubmit={submit} data-testid="inviteForm">
			<VStack gap={2} align="stretch">
				<Text tag="h2" size="4" weight="700">
					{invite.isReset ? (
						<Trans>Choose a new password</Trans>
					) : (
						<Trans>Set up your account</Trans>
					)}
				</Text>
				<Text tag="p">
					<Trans>Your username is</Trans> <strong>{invite.username}</strong>.
				</Text>
				{/* Lets password managers file the new password under the username. */}
				<input
					type="text"
					name="username"
					autocomplete="username"
					value={invite.username}
					readOnly
					hidden
				/>
				{!invite.isReset && (
					<Field
						label={<Trans>Display name</Trans>}
						type="text"
						name="name"
						autocomplete="name"
						maxLength={60}
						value={name}
						onInput={e => setName(e.target.value)}
					/>
				)}
				<NewPasswordFields
					password={password}
					confirm={confirm}
					setPassword={setPassword}
					setConfirm={setConfirm}
				/>
				<FormError message={error} />
				<HStack gap={2} justify="flex-end">
					<button
						type="submit"
						class={`btn btn--primary ${busy ? 'is-loading' : ''}`}
						disabled={busy || !password || !confirm}
					>
						{invite.isReset ? (
							<Trans>Save password</Trans>
						) : (
							<Trans>Create account</Trans>
						)}
					</button>
				</HStack>
			</VStack>
		</form>
	);
}

function ChangePassword({ username }) {
	const [open, setOpen] = useState(false);
	const [current, setCurrent] = useState('');
	const [password, setPassword] = useState('');
	const [confirm, setConfirm] = useState('');
	const { error, setError, busy, submit } = useSubmit(async () => {
		const problem = passwordProblem(password, confirm);
		if (problem) {
			setError(problem);
			return;
		}
		await changePassword(current, password);
		setOpen(false);
		setCurrent('');
		setPassword('');
		setConfirm('');
		alertsService.add(
			'Password changed. Other browsers have been logged out.'
		);
	});
	if (!open) {
		return (
			<button
				type="button"
				class="btn"
				onClick={() => setOpen(true)}
				data-testid="changePasswordButton"
			>
				<Trans>Change password</Trans>
			</button>
		);
	}
	return (
		<form onSubmit={submit} data-testid="changePasswordForm">
			<VStack gap={2} align="stretch">
				<input
					type="text"
					name="username"
					autocomplete="username"
					value={username}
					readOnly
					hidden
				/>
				<Field
					label={<Trans>Current password</Trans>}
					type="password"
					name="current-password"
					autocomplete="current-password"
					value={current}
					onInput={e => setCurrent(e.target.value)}
				/>
				<NewPasswordFields
					password={password}
					confirm={confirm}
					setPassword={setPassword}
					setConfirm={setConfirm}
				/>
				<FormError message={error} />
				<HStack gap={2} justify="flex-end">
					<button type="button" class="btn" onClick={() => setOpen(false)}>
						<Trans>Cancel</Trans>
					</button>
					<button
						type="submit"
						class={`btn btn--primary ${busy ? 'is-loading' : ''}`}
						disabled={busy || !current || !password || !confirm}
					>
						<Trans>Save password</Trans>
					</button>
				</HStack>
			</VStack>
		</form>
	);
}

const DEFAULT_AVATAR =
	"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23ccc' d='M12,19.2C9.5,19.2 7.29,17.92 6,16C6.03,14 10,12.9 12,12.9C14,12.9 17.97,14 18,16C16.71,17.92 14.5,19.2 12,19.2M12,5A3,3 0 0,1 15,8A3,3 0 0,1 12,11A3,3 0 0,1 9,8A3,3 0 0,1 12,5M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12C22,6.47 17.5,2 12,2Z'/%3E%3C/svg%3E";

export function avatarOf(user) {
	return (user && user.avatarUrl) || DEFAULT_AVATAR;
}

function SyncStatus({ sync }) {
	if (sync.status === 'syncing') return <Trans>Syncing…</Trans>;
	if (sync.status === 'offline') {
		return (
			<Trans>
				Can't reach the server. Changes stay in this browser and sync when you
				are back online.
			</Trans>
		);
	}
	if (sync.status === 'error') {
		return (
			<span>
				<Trans>Sync problem:</Trans> {sync.error}
			</span>
		);
	}
	if (sync.lastSyncedAt) {
		return (
			<span>
				<Trans>Synced at</Trans>{' '}
				{new Date(sync.lastSyncedAt).toLocaleTimeString()}
			</span>
		);
	}
	return <Trans>Not synced yet</Trans>;
}

/**
 * Account modal body: who is signed in, how sync is doing, and log out.
 */
export function Account({ user, sync, onSyncNow, onLogout }) {
	if (!user) return null;
	return (
		<VStack gap={3} align="stretch" data-testid="accountModal">
			<HStack gap={2} align="center">
				<img
					src={avatarOf(user)}
					width="48"
					height="48"
					alt=""
					class="profile-modal__avatar-img"
				/>
				<VStack gap={0} align="flex-start">
					<Text tag="h2" size="4" weight="700">
						{user.name || user.login}
					</Text>
					<Text appearance="secondary">@{user.login}</Text>
				</VStack>
			</HStack>
			<Text tag="p">
				<Trans>
					Saved creations and collections sync between the browsers you sign in
					on.
				</Trans>
			</Text>
			<Text tag="p" appearance="secondary" data-testid="syncStatus">
				<SyncStatus sync={sync} />
			</Text>
			<HStack gap={2} justify="flex-end">
				<button
					type="button"
					class="btn"
					onClick={onSyncNow}
					disabled={sync.status === 'syncing'}
				>
					<Trans>Sync now</Trans>
				</button>
				<button
					type="button"
					class="btn"
					onClick={onLogout}
					data-testid="logoutButton"
				>
					<Trans>Log out</Trans>
				</button>
			</HStack>
			<Text tag="p" appearance="secondary">
				<Trans>Logging out leaves your creations in this browser.</Trans>
			</Text>
			<ChangePassword username={user.login} />
		</VStack>
	);
}
