/**
 * External destinations the app links out to.
 *
 * Shared rather than inlined: the repository URL is now referenced from both the title bar
 * and the settings page, and a project that gets forked or renamed should only have to
 * change it here.
 */
export const GITHUB_REPOSITORY_URL = "https://github.com/Pant0x/OpenTune";
export const GITHUB_NEW_ISSUE_URL = `${GITHUB_REPOSITORY_URL}/issues/new/choose`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPOSITORY_URL}/releases`;
export const GITHUB_TERMS_URL = `${GITHUB_REPOSITORY_URL}/blob/main/TERMS.md`;
export const GITHUB_PRIVACY_URL = `${GITHUB_REPOSITORY_URL}/blob/main/PRIVACY.md`;

