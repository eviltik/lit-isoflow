/**
 * Constants ported from Isoflow's src/config.ts.
 * Tile geometry values must not change: they define the isometric projection
 * and are baked into every existing diagram.
 */

export const UNPROJECTED_TILE_SIZE = 100;

export const TILE_PROJECTION_MULTIPLIERS = {
  width: 1.415,
  height: 0.819
};

export const PROJECTED_TILE_SIZE = {
  width: UNPROJECTED_TILE_SIZE * TILE_PROJECTION_MULTIPLIERS.width,
  height: UNPROJECTED_TILE_SIZE * TILE_PROJECTION_MULTIPLIERS.height
};

export const DEFAULT_COLOR = {
  id: '__DEFAULT__',
  value: '#a5b8f3'
};

export const DIAGRAM_BACKGROUND_COLOR = '#f6faff';

export const DEFAULT_FONT_FAMILY = 'Roboto, Arial, sans-serif';

export const VIEW_DEFAULTS = {
  name: 'Untitled view',
  items: [],
  connectors: [],
  rectangles: [],
  textBoxes: []
};

export const VIEW_ITEM_DEFAULTS = {
  labelHeight: 80
};

export const CONNECTOR_DEFAULTS = {
  width: 10,
  description: '',
  anchors: [],
  style: 'SOLID'
};

// The boundaries of the search area for the pathfinder algorithm
// is the grid that encompasses the two nodes + the offset below.
export const CONNECTOR_SEARCH_OFFSET = { x: 1, y: 1 };

export const TEXTBOX_DEFAULTS = {
  orientation: 'X',
  fontSize: 0.6,
  content: 'Text'
};

export const TEXTBOX_PADDING = 0.2;
export const TEXTBOX_FONT_WEIGHT = 'bold';

/** Facteur d'un cran de zoom (multiplicatif : ×1,25 en avant, ÷1,25 en arrière). */
export const ZOOM_STEP = 1.25;

/**
 * Plancher du zoom manuel. Volontairement très bas : un schéma de plusieurs
 * milliers de nœuds ne tient à l'écran qu'à quelques pour cent, et l'ancienne
 * valeur (0,2) interdisait de le voir en entier.
 *
 * Pas zéro pour autant : le zoom divise (écran → tuile, taille de la scène),
 * donc 0 ferait exploser la géométrie. 1 % est le « à l'infini » utile.
 */
export const MIN_ZOOM = 0.01;

/**
 * Plafond du zoom manuel. Isoflow le fixait à 1 (100 %), ce qui interdisait
 * d'agrandir pour placer une icône précisément — sans raison technique.
 */
export const MAX_ZOOM = 4;

/**
 * Plafond du zoom appliqué par `fit()`. Distinct de MAX_ZOOM : ajuster un
 * petit schéma ne doit pas l'agrandir au-delà de sa taille naturelle.
 */
export const MAX_FIT_ZOOM = 1;
export const TRANSFORM_ANCHOR_SIZE = 30;
export const TRANSFORM_CONTROLS_COLOR = '#0392ff';

/**
 * The largest model the schema accepts: this many elements placed in the
 * views — nodes, connectors, zones, text boxes, every view added up — and as
 * many entries in each supporting list (model items, icons, colours, views).
 *
 * Validation produces one issue per invalid element, with no cap of its own:
 * a model of millions of junk entries exhausted memory before a single error
 * came out (GHSA-mrhx-c7xc-m3w5). The limit is what bounds that, so a model
 * above it is refused outright, before its elements are looked at. 50 000 is
 * five times what the component can usefully show at once.
 */
export const MAX_MODEL_ELEMENTS = 50000;

export const INITIAL_DATA = {
  title: 'Untitled',
  version: '',
  icons: [],
  colors: [DEFAULT_COLOR],
  items: [],
  views: []
};

export const INITIAL_SCENE_STATE = {
  connectors: {},
  textBoxes: {}
};

export const DEFAULT_ICON = {
  id: 'default',
  name: 'block',
  isIsometric: true,
  url: ''
};

/**
 * The only user-facing strings the component owns. Everything else visible on
 * screen comes from the model or from the host app, so a full i18n layer would
 * be overkill: override these through the `strings` property instead.
 */
export const DEFAULT_STRINGS = {
  /** Name given to a node created with the place-icon tool. */
  untitledItem: 'Untitled',
  /** Prefix of the message shown when the model fails validation. */
  invalidModel: 'Invalid diagram model'
};

export const DEFAULT_LABEL_HEIGHT = 20;
export const PROJECT_BOUNDING_BOX_PADDING = 3;
export const MARKDOWN_EMPTY_VALUE = '<p><br></p>';
