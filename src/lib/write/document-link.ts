/** The page opens on Needs you, which draws one answer (D-658), so a link to a place in the document asks for All. */
const page = (rfp_id: string) => `/rfps/${rfp_id}/drafting/document`;
export const answerInDocument = (rfp_id: string, requirement_id: string) => `${page(rfp_id)}?show=all#q-${requirement_id}`;
export const sectionInDocument = (rfp_id: string, section_id: string) => `${page(rfp_id)}?show=all#section-${section_id}`;
/** Everything on the Document: comments and sections show only there. */
export const wholeDocument = (rfp_id: string) => `${page(rfp_id)}?show=all`;
/** The answer open on its own, with its next step. */
export const openAnswer = (rfp_id: string, requirement_id: string) => `${page(rfp_id)}?a=${encodeURIComponent(requirement_id)}`;
