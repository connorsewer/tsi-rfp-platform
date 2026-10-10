import { z } from "zod";

// Zod checks whether it may compile its parsers with `Function`, which the enforced script policy
// (D-110) refuses and the browser reports on every page load. In the browser it parses without that.
z.config({ jitless: true });
