/**
 * client/orgjoin.js - the words a member of an organization signs, in Testimonia, to join that
 * organization's Promissa community with their voter code (services/identity/orgdir.js checks them).
 * Shared by the app (which shows them) and the sign-up service (which checks them), so they match.
 */
'use strict';

/** The exact words to sign: this community and this voter code, nothing else. */
const joinText = (slug, commitment) => `Join the Promissa community "${slug}" with voter code ${commitment}.`;

module.exports = { joinText };
