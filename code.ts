// Emoji Picker plugin main code
// Shows UI and inserts selected emoji into current selection

figma.showUI(__html__, { width: 420, height: 520 });

type InsertEmojiMessage = {
  type: "insert-emoji";
  // svg is the Twemoji vector; missing only if it couldn't be downloaded.
  // name is the emoji's name (e.g. "Grinning face"), used for the layer.
  payload: { emoji: string; svg?: string; name?: string };
};

type RequestEmojiImageMessage = {
  type: "request-emoji-image";
  payload: { emoji: string };
};

type AddRecentMessage = {
  type: "add-recent";
  payload: { emoji: string };
};

type GetRecentsMessage = { type: "get-recents" };

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

async function tryLoadFont(font: FontName): Promise<boolean> {
  try {
    await figma.loadFontAsync(font);
    return true;
  } catch {
    return false;
  }
}

// True when every font used in the text layer is available and loaded.
async function canEditText(node: TextNode): Promise<boolean> {
  if (node.hasMissingFont) return false;
  const fonts =
    node.characters.length > 0
      ? node.getRangeAllFontNames(0, node.characters.length)
      : [node.fontName as FontName];
  for (const font of fonts) {
    if (!(await tryLoadFont(font))) return false;
  }
  return true;
}

// Finds a font that can be loaded: Inter first, then common fallbacks,
// then anything installed.
async function pickLoadableFont(): Promise<FontName> {
  const preferred: FontName[] = [
    { family: "Inter", style: "Regular" },
    { family: "Roboto", style: "Regular" },
    { family: "Arial", style: "Regular" },
  ];
  for (const font of preferred) {
    if (await tryLoadFont(font)) return font;
  }
  const available = await figma.listAvailableFontsAsync();
  for (const { fontName } of available) {
    if (fontName.style === "Regular" && (await tryLoadFont(fontName))) {
      return fontName;
    }
  }
  throw new Error("no font could be loaded");
}

// Layers this plugin created in this run. Selecting one of these doesn't
// count as choosing a text layer to add to: the next emoji gets its own layer.
const createdIds = new Set<string>();
let lastCreated: SceneNode | null = null;

// Places a new layer next to the previous one, or at the viewport centre.
function placeAndSelect(node: SceneNode) {
  if (lastCreated && !lastCreated.removed && lastCreated.parent) {
    node.x = lastCreated.x + lastCreated.width + 8;
    node.y = lastCreated.y;
  } else {
    const center = figma.viewport.center;
    node.x = center.x;
    node.y = center.y;
  }
  createdIds.add(node.id);
  lastCreated = node;
  figma.currentPage.selection = [node];
}

async function createEmojiText(emoji: string): Promise<TextNode> {
  const font = await pickLoadableFont();
  const node = figma.createText();
  node.fontName = font;
  node.characters = emoji;
  placeAndSelect(node);
  return node;
}

function createEmojiVector(name: string, svg: string, height: number) {
  const node = figma.createNodeFromSvg(svg);
  node.name = name;
  if (node.height > 0) node.rescale(height / node.height);
  placeAndSelect(node);
  return node;
}

figma.ui.onmessage = async (
  msg:
    | InsertEmojiMessage
    | RequestEmojiImageMessage
    | AddRecentMessage
    | GetRecentsMessage
    | { type: "notify"; payload: { text: string } }
    | { type: "close" }
) => {
  if (msg.type === "insert-emoji") {
    const { emoji, svg, name } = msg.payload;
    try {
      const selection = figma.currentPage.selection;
      const selected =
        selection.length === 1 &&
        selection[0].type === "TEXT" &&
        !createdIds.has(selection[0].id)
          ? (selection[0] as TextNode)
          : null;

      if (svg) {
        // Match the selected text's size when there is one.
        const fontSize = selected ? selected.fontSize : 32;
        createEmojiVector(
          name || emoji,
          svg,
          typeof fontSize === "number" ? fontSize : 32
        );
        figma.notify("Inserted emoji");
        return;
      }

      // Fallback when the vector couldn't be downloaded: insert as text.
      // Add to a text layer the user selected, but only if every font in it
      // can be loaded. Otherwise put the emoji in a new layer.
      let fallbackReason = "";
      if (selected) {
        if (await canEditText(selected)) {
          selected.insertCharacters(selected.characters.length, emoji);
          figma.notify("Added emoji to the selected text layer");
          return;
        }
        fallbackReason = " (selected text uses a font that isn't available)";
      }

      await createEmojiText(emoji);
      figma.notify("Inserted emoji as a new layer" + fallbackReason);
    } catch (err) {
      figma.notify("Failed to insert emoji: " + errorMessage(err), {
        error: true,
      });
    }
    return;
  }

  if (msg.type === "request-emoji-image") {
    const emoji = msg.payload.emoji;
    try {
      await figma
        .loadFontAsync({ family: "Inter", style: "Regular" })
        .catch(() => undefined);
      const t = figma.createText();
      try {
        t.fontName = { family: "Inter", style: "Regular" };
      } catch {}
      try {
        t.fontSize = 64;
      } catch {}
      t.characters = emoji;
      figma.currentPage.appendChild(t);
      const bytes = await t.exportAsync({ format: "PNG" });
      // Send raw bytes; UI will construct a blob URL
      figma.ui.postMessage({ type: "emoji-image", payload: { emoji, bytes } });
      t.remove();
    } catch {
      // Ignore
    }
    return;
  }

  if (msg.type === "add-recent") {
    const emoji = msg.payload.emoji;
    try {
      const key = "emojiPickerRecents";
      const existing = (await figma.clientStorage.getAsync(key)) as
        | string[]
        | undefined;
      const list = Array.isArray(existing) ? existing : [];
      const filtered = list.filter((e) => e !== emoji);
      filtered.unshift(emoji);
      const next = filtered.slice(0, 8);
      await figma.clientStorage.setAsync(key, next);
      figma.ui.postMessage({ type: "recents", payload: next });
    } catch {
      // ignore
    }
    return;
  }

  if (msg.type === "get-recents") {
    try {
      const key = "emojiPickerRecents";
      const existing = (await figma.clientStorage.getAsync(key)) as
        | string[]
        | undefined;
      figma.ui.postMessage({
        type: "recents",
        payload: Array.isArray(existing) ? existing : [],
      });
    } catch {
      figma.ui.postMessage({ type: "recents", payload: [] });
    }
    return;
  }

  if (msg.type === "notify") {
    figma.notify(msg.payload.text);
    return;
  }

  if (msg.type === "close") {
    figma.closePlugin();
  }
};
