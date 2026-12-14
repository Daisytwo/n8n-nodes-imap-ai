import type { ICredentialType } from 'n8n-workflow';
import { oauthFields } from './shared';
export class ImapGoogleOAuth2Api implements ICredentialType {
	name = 'imapGoogleOAuth2Api';
	displayName = 'IMAP Google OAuth2 API';
	extends = ['oAuth2Api'];
	// eslint-disable-next-line n8n-nodes-base/cred-class-field-documentation-url-miscased -- GitHub project URL
	documentationUrl = 'https://github.com/Daisytwo/n8n-nodes-imap-ai';
	properties = oauthFields('google');
}
