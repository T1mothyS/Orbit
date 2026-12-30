/** Shared library records. Older detail responses are narrowed by the client. */
export type LibraryKind = 'fragment' | 'article';

export type LibraryType = 'knowledge' | 'insight' | 'framework' | 'experience' | 'tutorial' | 'reference';

export type LibraryStatus = 'draft' | 'active' | 'archived';

export type RelationStatus = 'confirmed' | 'suggested' | 'unresolved';

export interface LibraryRelation {
  sourceId: string;
  targetSourceId: string;
  type: string;
  label: string;
  status: RelationStatus;
  targetEntryId?: string;
  targetTitle?: string;
  targetStatus?: LibraryStatus;
}

export interface LibraryEntry {
  id: string;
  kind: LibraryKind;
  type: LibraryType;
  sourceId: string | null;
  slug: string | null;
  title: string | null;
  content?: string;
  html?: string;
  summary: string;
  tags: string[];
  status: LibraryStatus;
  sourceType: string;
  sourceRef: string | null;
  sourceUrl: string | null;
  metadata: Record<string, unknown>;
  relations: LibraryRelation[];
  contentHash: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  archivedAt: string | null;
}

export interface LibraryVersion {
  metadata?: Record<string, unknown>;
  id: string;
  entryId: string;
  contentHash: string;
  title: string | null;
  summary: string;
  content: string;
  tags: string[];
  relations: LibraryRelation[];
  createdAt: string;
}

export interface LibraryComment {
  id: string;
  entryId: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}
