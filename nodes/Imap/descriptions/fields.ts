import type { IDisplayOptions, INodeProperties, INodePropertyOptions } from 'n8n-workflow';

export function field(
	name: string,
	displayName: string,
	extra: Partial<INodeProperties> = {},
): INodeProperties {
	return { displayName, name, type: 'string', default: '', ...extra };
}
export function toggle(name: string, label: string, description: string) {
	return field(name, label, {
		type: 'boolean',
		default: false,
		description: 'Whether to ' + description,
	});
}
export function num(name: string, label: string, value: number, minValue = 1) {
	return field(name, label, { type: 'number', typeOptions: { minValue }, default: value });
}
export function collection(name: string, title: string, options: INodeProperties[]) {
	return field(name, title, {
		type: 'collection',
		placeholder: 'Add ' + title,
		default: {},
		options: options.sort((a, b) => a.displayName.localeCompare(b.displayName)),
	});
}
export function show(resource: string[], operation?: string[], version?: number[]) {
	return {
		show: {
			resource,
			...(operation ? { operation } : {}),
			...(version ? { '@version': version } : {}),
		},
	} satisfies IDisplayOptions;
}
export function operations(
	resource: string,
	initial: string,
	ops: Record<string, [string, string]>,
) {
	const options: INodePropertyOptions[] = Object.entries(ops)
		.map(([value, [name, description]]) => ({ value, name, description, action: description }))
		.sort((a, b) => a.name.localeCompare(b.name));
	return field('operation', 'Operation', {
		type: 'options',
		noDataExpression: true,
		displayOptions: show([resource]),
		default: initial,
		options,
	});
}
/** A list that is loaded from the server. `automatic` tells what happens without a choice. */
export function lookup(
	name: string,
	label: string,
	defaultValue: string,
	displayOptions: IDisplayOptions,
	automatic = '',
): INodeProperties {
	return field(name, label + ' Name or ID', {
		type: 'options',
		typeOptions: {
			loadOptionsMethod: name === 'flag' ? 'flags' : automatic ? 'foldersOrAutomatic' : 'folders',
			...(name === 'flag' ? { loadOptionsDependsOn: ['mailbox'] } : {}),
		},
		default: defaultValue,
		required: !automatic,
		...(automatic ? { placeholder: 'Automatic' } : {}),
		displayOptions,
		description:
			(automatic && automatic + ' ') +
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
	});
}
