import { GistExportSection } from './GistExportSection';

// There are no accounts or public creation urls on this install, so sharing
// means exporting the creation to a GitHub gist.
export function Share({ item, onGistExported }) {
	return <GistExportSection item={item} onGistExported={onGistExported} />;
}
