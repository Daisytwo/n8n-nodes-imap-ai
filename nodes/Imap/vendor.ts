// The only file that loads third-party libraries. The build replaces its output with a bundle,
// so the published package has no dependencies. n8n updates packages without a restart, and
// Node would otherwise keep looking for libraries in folders that the update has moved.
import ICAL from 'ical.js';
import MailComposer from 'nodemailer/lib/mail-composer';

export { htmlToText } from 'html-to-text';
export { ImapFlow } from 'imapflow';
export { simpleParser } from 'mailparser';
export { ICAL, MailComposer };
