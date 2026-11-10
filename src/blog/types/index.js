/**
 * @typedef {{type:string, attrs?:Object, marks?:Array<Object>, text?:string, content?:Array<ContentNode>}} ContentNode
 * @typedef {{mediaId:string, width:number, height:number, alt?:string}} MediaReference
 * @typedef {{title:string, slug:string, summary:string, content:ContentNode, categoryId:string, tagIds:string[], cover:MediaReference|null}} WorkingCopy
 * @typedef {WorkingCopy & {publishedAt:string, updatedAt:string}} PublishedSnapshot
 * @typedef {{id:string, working:WorkingCopy, published:PublishedSnapshot|null, version:number, createdAt:string, updatedAt:string, firstPublishedAt:string|null, deletedAt:string|null, pinned:boolean}} ArticleRecord
 * @typedef {{id:string, published:PublishedSnapshot, pinned:boolean, firstPublishedAt:string, createdAt:string, updatedAt:string, deletedAt:null}} PublicArticleRecord
 * @typedef {{id:string, name:string}} TaxonomyTerm
 * @typedef {{mediaId:string|null, width:number, height:number, displayWidth:number, align:'left'|'center'|'right', alt:string, caption:string, state:'ready'|'processing'|'error', uploadId:string|null, error:string}} ImageNodeAttributes
 *
 * Author methods always require a current version. Public reads intentionally
 * omit working copies. Published snapshots change only through publish().
 * Media IDs reference server-stored images; reading unpublished media requires author access.
 */
export {}
