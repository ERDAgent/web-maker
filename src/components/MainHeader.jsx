import { h } from 'preact';
import { Button } from './common';
import { Trans, NumberFormat, t } from '@lingui/macro';
import { I18n } from '@lingui/react';
import { Icon } from './Icons';
import { CollabButton } from './CollabButton';
import { avatarOf } from './Account';

export function MainHeader({
	currentItem,
	titleInputBlurHandler,
	runBtnClickHandler,
	assetsBtnHandler,
	isFileMode,
	onItemFork,
	multiplayerSession,
	multiplayerParticipants,
	multiplayerConnectionStatus,
	onMultiplayerBtnClick,
	onMultiplayerModalOpen,
	account,
	syncStatus,
	...props
}) {
	const isAutoPreviewOn =
		window.forcedSettings.autoPreview !== undefined
			? window.forcedSettings
			: props.isAutoPreviewOn;

	return (
		<I18n>
			{({ i18n }) => (
				<div class="main-header">
					<input
						type="text"
						id="titleInput"
						title={i18n._(t`Click to edit`)}
						class="item-title-input"
						value={currentItem.title}
						onBlur={titleInputBlurHandler}
					/>
					<div class="main-header__btn-wrap  flex  flex-v-center">
						{!isAutoPreviewOn && (
							<button
								class="btn btn btn--dark flex flex-v-center hint--rounded hint--bottom-left"
								aria-label={i18n._(t`Run preview (Ctrl/⌘ + Shift + 5)`)}
								onClick={runBtnClickHandler}
							>
								<svg>
									<use xlinkHref="#play-icon" />
								</svg>
								<Trans>Run</Trans>
							</button>
						)}
						<Button
							onClick={assetsBtnHandler}
							data-event-category="ui"
							data-event-action="addLibraryButtonClick"
							data-testid="addLibraryButton"
							class="btn btn--dark hint--rounded hint--bottom-left"
							aria-label={i18n._(t`Upload/Use assets`)}
						>
							<Trans>Assets</Trans>
						</Button>
						{!isFileMode && (
							<Button
								onClick={props.addLibraryBtnHandler}
								data-event-category="ui"
								data-event-action="addLibraryButtonClick"
								data-testid="addLibraryButton"
								class="btn btn--dark hint--rounded hint--bottom-left"
								aria-label={i18n._(t`Add a JS/CSS library`)}
							>
								<Trans>Add library</Trans>{' '}
								<span
									id="js-external-lib-count"
									style={`display:${
										props.externalLibCount ? 'inline' : 'none'
									}`}
									class="count-label"
								>
									<NumberFormat value={props.externalLibCount} />
								</span>
							</Button>
						)}

						{!window.IS_EXTENSION && (
							<button
								class="btn btn--dark hint--bottom-left"
								aria-label={i18n._(t`Export to GitHub Gist`)}
								data-testid="newButton"
								onClick={props.shareBtnHandler}
							>
								<svg viewBox="0 0 24 24">
									<path d="M18 16.08C17.24 16.08 16.56 16.38 16.04 16.85L8.91 12.7C8.96 12.47 9 12.24 9 12S8.96 11.53 8.91 11.3L15.96 7.19C16.5 7.69 17.21 8 18 8C19.66 8 21 6.66 21 5S19.66 2 18 2 15 3.34 15 5C15 5.24 15.04 5.47 15.09 5.7L8.04 9.81C7.5 9.31 6.79 9 6 9C4.34 9 3 10.34 3 12S4.34 15 6 15C6.79 15 7.5 14.69 8.04 14.19L15.16 18.34C15.11 18.55 15.08 18.77 15.08 19C15.08 20.61 16.39 21.91 18 21.91S20.92 20.61 20.92 19C20.92 17.39 19.61 16.08 18 16.08M18 4C18.55 4 19 4.45 19 5S18.55 6 18 6 17 5.55 17 5 17.45 4 18 4M6 13C5.45 13 5 12.55 5 12S5.45 11 6 11 7 11.45 7 12 6.55 13 6 13M18 20C17.45 20 17 19.55 17 19S17.45 18 18 18 19 18.45 19 19 18.55 20 18 20Z" />
								</svg>
								<Trans>Share</Trans>
							</button>
						)}

						<button
							class="btn btn--dark hint--bottom-left"
							aria-label={i18n._(t`Fork this creation`)}
							data-testid="headerForkButton"
							onClick={onItemFork}
						>
							<Icon name="fork" />
							<Trans>Fork</Trans>
						</button>

						{!isFileMode && account.collab && account.user && (
							<CollabButton
								multiplayerSession={multiplayerSession}
								multiplayerParticipants={multiplayerParticipants}
								multiplayerConnectionStatus={multiplayerConnectionStatus}
								onMultiplayerBtnClick={onMultiplayerBtnClick}
								onMultiplayerModalOpen={onMultiplayerModalOpen}
							/>
						)}

						<button
							class="btn btn--dark hint--rounded hint--bottom-left"
							aria-label={i18n._(t`Start a new creation`)}
							data-testid="newButton"
							onClick={props.newBtnHandler}
						>
							<svg viewBox="0 0 24 24">
								<path d="M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z" />
							</svg>
							<Trans>New</Trans>
						</button>

						{
							<button
								id="saveBtn"
								class={`btn btn--dark hint--rounded hint--bottom-left ${
									props.isSaving ? 'is-loading' : ''
								} ${props.unsavedEditCount ? 'is-marked' : 0}`}
								aria-label={i18n._(t`Save current creation (Ctrl/⌘ + S)`)}
								onClick={props.saveBtnHandler}
							>
								<svg viewBox="0 0 24 24">
									<path d="M15,9H5V5H15M12,19A3,3 0 0,1 9,16A3,3 0 0,1 12,13A3,3 0 0,1 15,16A3,3 0 0,1 12,19M17,3H5C3.89,3 3,3.9 3,5V19A2,2 0 0,0 5,21H19A2,2 0 0,0 21,19V7L17,3Z" />
								</svg>
								<svg class="btn-loader" width="15" height="15" stroke="#fff">
									<use xlinkHref="#loader-icon" />
								</svg>
								<Trans>Save</Trans>
							</button>
						}
						<button
							id="openItemsBtn"
							class={`btn btn--dark hint--rounded hint--bottom-left ${
								props.isFetchingItems ? 'is-loading' : ''
							}`}
							aria-label={i18n._(t`Open a saved creation (Ctrl/⌘ + O)`)}
							onClick={props.openBtnHandler}
						>
							<svg viewBox="0 0 24 24">
								<path d="M13,9V3.5L18.5,9M6,2C4.89,2 4,2.89 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2H6Z" />
							</svg>
							<svg class="btn-loader" width="15" height="15" stroke="#fff">
								<use xlinkHref="#loader-icon" />
							</svg>
							<Trans>Open</Trans>
						</button>
						{account.available && !account.user && (
							<Button
								onClick={props.loginBtnHandler}
								data-event-category="ui"
								data-event-action="loginButtonClick"
								data-testid="loginButton"
								class="btn btn--dark hint--rounded hint--bottom-left"
								aria-label={i18n._(
									t`Log in to sync your creations (invited accounts only)`
								)}
							>
								<Trans>Log in</Trans>
							</Button>
						)}
						{account.user && (
							<Button
								onClick={props.accountBtnHandler}
								data-event-category="ui"
								data-event-action="headerAvatarClick"
								data-testid="accountButton"
								aria-label={
									syncStatus === 'offline' || syncStatus === 'error'
										? i18n._(t`Account (sync is paused)`)
										: i18n._(t`Account and sync`)
								}
								class="btn btn--dark hint--rounded hint--bottom-left"
							>
								<img
									id="headerAvatarImg"
									width="20"
									height="20"
									alt=""
									src={avatarOf(account.user)}
									class="main-header__avatar-img"
									style={{
										opacity:
											syncStatus === 'offline' || syncStatus === 'error'
												? 0.5
												: 1
									}}
								/>
							</Button>
						)}
					</div>
				</div>
			)}
		</I18n>
	);
}
