/** A Blue Tracker post as the news list shows it, from `forum_posts`. */
export interface ForumPostPreview {
  /** The post's id on the forum; `GET /news/forum-post?id=` takes it. */
  id: number;
  topicId: number;
  topicTitle: string;
  topicSlug: string;
  /** The post on the forum, absolute. */
  url: string;
  /** Posts in the topic, the original included. */
  postsCount: number;
  /** The author's display name. */
  author: string;
  categoryId: number;
  /** Discourse's post type: 1 regular, 2 moderator action, 3 small action, 4 whisper. */
  postType: number;
  /** When the post was published; null where Rankwarden stored none. */
  createdAt: string | null;
}

export interface ForumPostsResponse {
  /** The category asked for, or null for every category. */
  categoryId: number | null;
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  posts: ForumPostPreview[];
}

/** One post in full: its preview, its text, and its author. */
export interface ForumPostResponse extends ForumPostPreview {
  /** The post's number within its topic: 1 opens the topic. */
  postNumber: number | null;
  /** Edits included; equal to `createdAt` for a post never edited. */
  updatedAt: string | null;
  author: string;
  authorTitle: string | null;
  /** The author's avatar, absolute, 120 px. */
  avatarUrl: string | null;
  /**
   * The post as the forum renders it, links and images made absolute. The
   * forum's own HTML: sanitize it before inserting it into a page.
   */
  html: string;
  /** The post as its author wrote it, in Markdown; null when the forum gives none. */
  markdown: string | null;
  replyCount: number | null;
  /** When Soulseeker read the post from the forum. */
  fetchedAt: string;
}

/** A forum category, as `categoryId` on the posts names it. */
export interface ForumCategory {
  id: number;
  name: string;
  slug: string;
  /** The category it sits in; null for a top-level one. */
  parentId: number | null;
  /** The forum's colour for it, `#0088cc`; null when it has none. */
  color: string | null;
  /** The colour of text drawn on `color`. */
  textColor: string | null;
  /** The forum's order, lowest first; null when it gives none. */
  position: number | null;
}

export interface ForumCategoriesResponse {
  /** In the forum's order. */
  categories: ForumCategory[];
}
