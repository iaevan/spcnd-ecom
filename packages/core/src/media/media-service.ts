import type { SpcndDb } from '@spacendigital/db';
import type { MediaSource, PaginatedResult } from '@spacendigital/types';
import { and, asc, desc, eq, like, or, sql } from 'drizzle-orm';
import type { Media } from '../entities.js';
import { NotFoundError, SpcndError } from '../errors.js';
import { contains, everyWord } from '../search/words.js';
import type { MediaAdapter } from '../services/interfaces.js';
import { nowIso, randomString, slugify } from '../utils.js';
import { readPicture } from './picture.js';

export interface UploadMediaInput {
  fileName: string;
  data: Uint8Array;
  contentType: string;
  alt?: string;
  width?: number;
  height?: number;
}

export interface AttachMediaInput {
  ownerType: 'product' | 'product_variation' | 'category';
  ownerId: number;
  sortOrder?: number;
}

export interface AddPictureInput {
  data: Uint8Array;
  /** Only its words are used, for the address. The kind of file comes from the bytes. */
  name?: string;
  /** What is in it, for people who can't see it. */
  alt?: string;
}

export interface MediaListQuery {
  page?: number;
  perPage?: number;
  /** Looks in the name and in the description. */
  search?: string;
}

interface Deps {
  db: SpcndDb;
  /** Byte storage. Absent adapter still allows external-URL media rows. */
  adapter?: MediaAdapter;
}

/**
 * Media rows + ownership links; bytes live behind MediaAdapter
 * (docs/EDGE_V2_HARDENING.md gap 3 — no fs access outside adapter impls).
 */
export class MediaService {
  constructor(private readonly deps: Deps) {}

  async get(id: number): Promise<Media> {
    const { db } = this.deps;
    const rows = await db.drizzle.select().from(db.schema.media).where(eq(db.schema.media.id, id));
    const media = rows[0];
    if (!media) throw new NotFoundError('Media', id);
    return media;
  }

  /** Newest first. */
  async list(query: MediaListQuery = {}): Promise<PaginatedResult<Media>> {
    const { drizzle, schema } = this.deps.db;
    const { media } = schema;
    const page = Math.max(1, query.page ?? 1);
    const perPage = Math.min(100, Math.max(1, query.perPage ?? 10));
    const where = query.search
      ? everyWord(query.search, (word) => or(contains(media.name, word), contains(media.alt, word)))
      : undefined;
    const items = await drizzle
      .select()
      .from(media)
      .where(where)
      .orderBy(desc(media.id))
      .limit(perPage)
      .offset((page - 1) * perPage);
    const counted = await drizzle.select({ count: sql<number>`count(*)` }).from(media).where(where);
    const total = Number(counted[0]?.count ?? 0);
    return { items, total, totalPages: Math.ceil(total / perPage), page, perPage };
  }

  /**
   * Keep a picture for the shop. Refuses what isn't one, whatever its name
   * says, since anyone can load it afterwards.
   */
  async addPicture({ data, name = '', alt }: AddPictureInput): Promise<Media> {
    const picture = readPicture(data);
    if (!picture) {
      throw new SpcndError(
        "That isn't a picture a shop can show. Use JPG, PNG, WebP, GIF or AVIF.",
        'media_not_a_picture',
      );
    }
    const { mimeType, extension, width, height } = picture;
    const words = name
      .replace(/\.\w{1,5}$/, '')
      .trim()
      .slice(0, 80);
    return this.upload({
      fileName: `${words || 'picture'}${extension}`,
      data,
      contentType: mimeType,
      alt: alt?.trim() || undefined,
      width,
      height,
    });
  }

  /**
   * A stored picture by its key, for showing it on a page. Undefined for
   * everything else in the same storage, such as files people pay for.
   */
  async findPicture(
    key: string,
  ): Promise<{ media: Media; open: () => Promise<ReadableStream<Uint8Array>> } | undefined> {
    const { db, adapter } = this.deps;
    const t = db.schema.media;
    const stream = adapter?.stream?.bind(adapter);
    if (!stream) return undefined;
    const rows = await db.drizzle
      .select()
      .from(t)
      .where(and(eq(t.sourceId, key), eq(t.source, 'local'), like(t.mimeType, 'image/%')));
    const media = rows[0];
    // Some databases compare without looking at capitals; a file name does.
    if (!media || media.sourceId !== key) return undefined;
    return { media, open: () => stream(key) };
  }

  async update(id: number, changes: { name?: string; alt?: string | null }): Promise<Media> {
    const { drizzle, schema } = this.deps.db;
    const media = await this.get(id);
    const next = {
      name: changes.name ?? media.name,
      alt: changes.alt === undefined ? media.alt : changes.alt,
    };
    await drizzle.update(schema.media).set(next).where(eq(schema.media.id, id));
    return { ...media, ...next };
  }

  /** Store bytes via the adapter and create the media row. */
  async upload(input: UploadMediaInput, source: MediaSource = 'local'): Promise<Media> {
    const { db, adapter } = this.deps;
    if (!adapter) {
      throw new SpcndError(
        'This shop has no place to keep files. Give createSpcndApp a mediaAdapter.',
        'media_adapter_missing',
        501,
      );
    }
    const dot = input.fileName.lastIndexOf('.');
    const base = dot > 0 ? input.fileName.slice(0, dot) : input.fileName;
    const ext = dot > 0 ? input.fileName.slice(dot).toLowerCase() : '';
    // Plain letters only: not every file store takes the others.
    const key = `${slugify(base).replace(/[^a-z0-9-]/g, '')}-${randomString(8)}${ext}`;
    const { url } = await adapter.put(key, input.data, input.contentType);
    const s = db.schema;
    await db.drizzle.insert(s.media).values({
      url,
      alt: input.alt ?? null,
      name: input.fileName,
      mimeType: input.contentType,
      source,
      sourceId: key,
      width: input.width ?? null,
      height: input.height ?? null,
      fileSize: input.data.byteLength,
      dateCreated: nowIso(),
    });
    const rows = await db.drizzle.select().from(s.media).where(eq(s.media.url, url));
    const row = rows[rows.length - 1];
    if (!row) throw new SpcndError('Media insert failed', 'media_insert_failed', 500);
    return row;
  }

  /** Register an external URL without storing bytes. */
  async addExternal(url: string, alt?: string, name?: string): Promise<Media> {
    const { db } = this.deps;
    const s = db.schema;
    await db.drizzle.insert(s.media).values({
      url,
      alt: alt ?? null,
      name: name ?? null,
      source: 'external',
      dateCreated: nowIso(),
    });
    const rows = await db.drizzle.select().from(s.media).where(eq(s.media.url, url));
    const row = rows[rows.length - 1];
    if (!row) throw new SpcndError('Media insert failed', 'media_insert_failed', 500);
    return row;
  }

  async delete(id: number): Promise<void> {
    const { db, adapter } = this.deps;
    const media = await this.get(id);
    // The row first: a file nobody points at does less harm than a broken picture.
    await db.drizzle.delete(db.schema.media).where(eq(db.schema.media.id, id));
    if (media.source !== 'external' && media.sourceId && adapter) {
      await adapter.delete(media.sourceId);
    }
  }

  async attach(mediaId: number, link: AttachMediaInput): Promise<void> {
    const { db } = this.deps;
    await this.get(mediaId);
    const s = db.schema;
    const existing = await db.drizzle
      .select()
      .from(s.mediaLinks)
      .where(
        and(
          eq(s.mediaLinks.mediaId, mediaId),
          eq(s.mediaLinks.ownerType, link.ownerType),
          eq(s.mediaLinks.ownerId, link.ownerId),
        ),
      );
    if (existing.length > 0) {
      await db.drizzle
        .update(s.mediaLinks)
        .set({ sortOrder: link.sortOrder ?? 0 })
        .where(
          and(
            eq(s.mediaLinks.mediaId, mediaId),
            eq(s.mediaLinks.ownerType, link.ownerType),
            eq(s.mediaLinks.ownerId, link.ownerId),
          ),
        );
      return;
    }
    await db.drizzle.insert(s.mediaLinks).values({
      mediaId,
      ownerType: link.ownerType,
      ownerId: link.ownerId,
      sortOrder: link.sortOrder ?? 0,
    });
  }

  async detach(mediaId: number, ownerType: string, ownerId: number): Promise<void> {
    const { db } = this.deps;
    const s = db.schema;
    await db.drizzle
      .delete(s.mediaLinks)
      .where(
        and(
          eq(s.mediaLinks.mediaId, mediaId),
          eq(s.mediaLinks.ownerType, ownerType),
          eq(s.mediaLinks.ownerId, ownerId),
        ),
      );
  }

  /** Gallery for an owner, sorted. */
  async forOwner(ownerType: string, ownerId: number): Promise<Media[]> {
    const { db } = this.deps;
    const s = db.schema;
    const rows = await db.drizzle
      .select({ media: s.media, sortOrder: s.mediaLinks.sortOrder })
      .from(s.mediaLinks)
      .innerJoin(s.media, eq(s.media.id, s.mediaLinks.mediaId))
      .where(and(eq(s.mediaLinks.ownerType, ownerType), eq(s.mediaLinks.ownerId, ownerId)))
      .orderBy(asc(s.mediaLinks.sortOrder), asc(s.mediaLinks.mediaId));
    return rows.map((r) => r.media);
  }
}
