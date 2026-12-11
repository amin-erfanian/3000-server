// Brand slug from its English title: lower case, every run of other characters becomes one dash.
// The seller panel mirrors this to preview the slug, so keep both in sync.
const brandSlug = (text) =>
  text
    .toString()
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

module.exports = brandSlug;
