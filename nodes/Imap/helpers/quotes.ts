const from = /^(?:von|from):/;
// Outlook keeps this order. A form or a ticket with "Von:" and "Datum:" does not have all three.
const following = [/^(?:gesendet|sent|datum|date):/, /^(?:an|to):/, /^(?:betreff|subject):/];
// Bold labels arrive as "*Von:*" in some plain text versions.
const plain = (line: string) => line.replace(/\*/g, '').trim().normalize('NFC').toLowerCase();

/** "Am … schrieb …:" or "On … wrote:" in one line. */
function introduction(line: string): boolean {
	const marker = ' schrieb ';
	const author = line.startsWith('am ') ? line.indexOf(marker, 'am '.length + 1) : -1;
	return (
		(line.startsWith('on ') && line.endsWith(' wrote:') && line.length > 'on  wrote:'.length) ||
		(author !== -1 && line.endsWith(':') && author + marker.length < line.length - 1)
	);
}

/**
 * The same introduction, wrapped by the sender's mail program. Only an address at its end or a
 * quote right below tells it from two ordinary sentences.
 */
function wrappedIntroduction(lines: string[], index: number): boolean {
	let text = lines[index].trim();
	if (!/^(?:am|on) /i.test(text) || text.length > 300) return false;
	for (let next = index + 1; next <= index + 2 && next < lines.length; next++) {
		const line = lines[next].trim();
		if (!line || line.length > 300) return false;
		text += ' ' + line;
		if (!introduction(text.toLowerCase())) continue;
		const below = lines.slice(next + 1).find((x) => x.trim());
		return (
			/<\s*[^\s<>]+@[^\s<>]+>(?: wrote)?:$/i.test(text) ||
			(/\d/.test(lines[index]) && !!below?.trimStart().startsWith('>'))
		);
	}
	return false;
}

/** Header lines that Outlook puts above the previous message. */
function outlookHeader(lines: string[], index: number): boolean {
	if (!from.test(plain(lines[index]))) return false;
	let found = 0;
	// Long recipient lists can take several lines.
	for (const line of lines.slice(index + 1, index + 20))
		if (following[found].test(plain(line)) && ++found === following.length) return true;
	return false;
}

/** Remove quoted lines and everything below the introduction of a previous message. */
export function withoutQuotes(text: string): string {
	const lines = text.split('\n');
	const keep: string[] = [];
	for (const [index, line] of lines.entries()) {
		const header = line.trimEnd().toLowerCase();
		if (introduction(header) || wrappedIntroduction(lines, index)) break;
		if (/^-{2,} ?(?:original message|ursprüngliche nachricht) ?-{2,}$/.test(plain(line))) break;
		if (outlookHeader(lines, index)) {
			const above = keep.filter((x) => x.trim() && !/^\s*[_-]{5,}\s*$/.test(x));
			// A forwarded message is the content itself, not a quote.
			const forwarded = /weitergeleiteten? nachricht|forwarded message/i.test(above.at(-1) ?? '');
			if (above.length && !forwarded) {
				while (keep.length && /^\s*[_-]*\s*$/.test(keep[keep.length - 1])) keep.pop();
				break;
			}
		}
		if (!line.trimStart().startsWith('>')) keep.push(line);
	}
	return keep.join('\n');
}
