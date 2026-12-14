const { src, dest } = require('gulp');

/**
 * Kopiert SVG-Icons aus dem Source-Tree in das dist/-Verzeichnis.
 * Codex-Metadaten und SVGs werden in den gleichen Ausgabeordner kopiert.
 */
function buildIcons() {
	return src(['nodes/**/*.svg', 'nodes/**/*.node.json']).pipe(dest('dist/nodes'));
}

exports['build:icons'] = buildIcons;
