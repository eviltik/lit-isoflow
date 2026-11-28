/**
 * Model schemas ported from Isoflow's src/schemas/*.
 * The parsed model is the single source of truth consumed by <lit-isoflow>;
 * its JSON shape is interchangeable with Isoflow/FossFLOW exports.
 */
// A namespace import, not `import { z }`: zod 4's `z` export is an object
// holding every locale and every schema type, which bundlers that do not
// tree-shake through it (esbuild) ship whole — 560 kB instead of 200.
import * as z from 'zod';
import { MAX_MODEL_ELEMENTS } from './config.js';

/**
 * How many issues a list reports before it stops. Nobody reads past the first
 * few, and a model that is wrong everywhere carries several per element.
 */
const MAX_LIST_ISSUES = 100;

/**
 * Every list of the model goes through this, never through a bare `z.array`,
 * which has two ways of going wrong on a hostile model:
 *
 * - it yields one issue per invalid element with no cap (GHSA-mrhx-c7xc-m3w5):
 *   millions of junk entries exhaust memory before an error comes out. So the
 *   length is checked first — zod refuses an array longer than its `.max()`
 *   without looking inside — see MAX_MODEL_ELEMENTS;
 * - it merges each element's issues into its own with a spread, and throws a
 *   RangeError, not a validation error, once an element carries more than
 *   roughly 125 000 of them. So elements are validated here one at a time,
 *   and the list stops at MAX_LIST_ISSUES.
 */
const list = (schema) => {
  return z
    .array(z.unknown())
    .max(MAX_MODEL_ELEMENTS)
    .transform((values, ctx) => {
      const parsed = [];
      let reported = 0;

      for (let index = 0; index < values.length; index++) {
        const result = schema.safeParse(values[index]);

        if (result.success) {
          parsed.push(result.data);
          continue;
        }

        for (const issue of result.error.issues) {
          ctx.issues.push({
            ...issue,
            input: values[index],
            path: [index, ...issue.path]
          });
          reported++;
        }

        if (reported >= MAX_LIST_ISSUES) {
          const unchecked = values.length - index - 1;

          if (unchecked > 0) {
            ctx.issues.push({
              code: 'custom',
              message: `Stopped after ${reported} issues: ${unchecked} more entries were not checked`,
              input: values
            });
          }
          break;
        }
      }

      return parsed;
    });
};

/** Anchors are bounded as a whole: four per connector at the element limit. */
const MAX_MODEL_ANCHORS = MAX_MODEL_ELEMENTS * 4;

export const coordsSchema = z.object({
  x: z.number(),
  y: z.number()
});

const id = z.string();

const constrainedStrings = {
  name: z.string().max(100),
  description: z.string().max(1000)
};

export const colorSchema = z.object({
  id,
  value: z.string().max(7)
});

export const colorsSchema = list(colorSchema);

export const iconSchema = z.object({
  id,
  name: constrainedStrings.name,
  url: z.string(),
  collection: constrainedStrings.name.optional(),
  isIsometric: z.boolean().optional()
});

export const iconsSchema = list(iconSchema);

export const modelItemSchema = z.object({
  id,
  name: constrainedStrings.name,
  description: constrainedStrings.description.optional(),
  icon: id.optional()
});

export const modelItemsSchema = list(modelItemSchema);

export const connectorStyleOptions = ['SOLID', 'DOTTED', 'DASHED'];

export const anchorSchema = z.object({
  id,
  ref: z
    .object({
      item: id,
      anchor: id,
      tile: coordsSchema
    })
    .partial()
});

export const connectorSchema = z.object({
  id,
  description: constrainedStrings.description.optional(),
  color: id.optional(),
  width: z.number().optional(),
  style: z.enum(connectorStyleOptions).optional(),
  anchors: list(anchorSchema)
});

export const rectangleSchema = z.object({
  id,
  color: id.optional(),
  from: coordsSchema,
  to: coordsSchema
});

export const textBoxSchema = z.object({
  id,
  tile: coordsSchema,
  content: constrainedStrings.name,
  fontSize: z.number().optional(),
  orientation: z.union([z.literal('X'), z.literal('Y')]).optional()
});

export const viewItemSchema = z.object({
  id,
  tile: coordsSchema,
  labelHeight: z.number().optional()
});

export const viewSchema = z.object({
  id,
  lastUpdated: z.string().datetime().optional(),
  name: constrainedStrings.name,
  description: constrainedStrings.description.optional(),
  items: list(viewItemSchema),
  rectangles: list(rectangleSchema).optional(),
  connectors: list(connectorSchema).optional(),
  textBoxes: list(textBoxSchema).optional()
});

const lengthOf = (value) => {
  return Array.isArray(value) ? value.length : 0;
};

/**
 * The limit on each list is not enough on its own: lists nest (views ×
 * elements × anchors), and their limits multiply. This counts what the views
 * place as a whole — lengths only, nothing is validated yet — and is piped in
 * front of the views' own list, which then never sees an oversized model. It
 * reads whatever it is given: malformed views are the next step's job.
 *
 * The count itself is bounded: it stops at the first excess, so it never walks
 * more views or connectors than the limit allows.
 */
const viewsWithinBudget = z.any().check((ctx) => {
  // Too many views is the list's own `.max()` to report.
  if (!Array.isArray(ctx.value) || ctx.value.length > MAX_MODEL_ELEMENTS) {
    return;
  }

  let elements = 0;
  let anchors = 0;

  for (const view of ctx.value) {
    elements +=
      lengthOf(view?.items) +
      lengthOf(view?.connectors) +
      lengthOf(view?.rectangles) +
      lengthOf(view?.textBoxes);

    if (elements > MAX_MODEL_ELEMENTS) break;

    if (Array.isArray(view?.connectors)) {
      for (const connector of view.connectors) {
        anchors += lengthOf(connector?.anchors);
      }
    }

    if (anchors > MAX_MODEL_ANCHORS) break;
  }

  if (elements > MAX_MODEL_ELEMENTS) {
    ctx.issues.push({
      code: 'custom',
      message: `Too many elements: the views place more than ${MAX_MODEL_ELEMENTS}`,
      input: ctx.value
    });
  }

  if (anchors > MAX_MODEL_ANCHORS) {
    ctx.issues.push({
      code: 'custom',
      message: `Too many connector anchors: more than ${MAX_MODEL_ANCHORS}`,
      input: ctx.value
    });
  }
});

export const viewsSchema = viewsWithinBudget.pipe(list(viewSchema));

export const modelSchema = z.object({
  version: z.string().max(10).optional(),
  title: constrainedStrings.name,
  description: constrainedStrings.description.optional(),
  items: modelItemsSchema,
  views: viewsSchema,
  icons: iconsSchema,
  colors: colorsSchema
});
