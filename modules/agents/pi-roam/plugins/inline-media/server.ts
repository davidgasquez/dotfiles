import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";

// Only the new-session composer plays local Files before upload. Files already allows same-origin streams.
export default defineFacet((_host, self) => {
  self.contribute(Http, { csp: { "media-src": ["blob:"] } });
});
