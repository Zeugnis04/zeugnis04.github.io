// Adobe Caslon's dollar sign has two vertical strokes; wrap every literal "$"
// in prose in <span class="dollar"> so CSS can set it in a single-stroke
// face (Minion 3). Code, math and raw HTML blocks are left alone.
const SKIP = new Set(["code", "pre", "script", "style", "svg", "math", "mjx-container"]);

export function rehypeDollar() {
  const walk = (node) => {
    if (!node.children) return;
    const out = [];
    for (const child of node.children) {
      if (child.type === "element") {
        if (!SKIP.has(child.tagName)) walk(child);
        out.push(child);
      } else if (child.type === "text" && child.value.includes("$")) {
        const parts = child.value.split("$");
        parts.forEach((part, i) => {
          if (i > 0) {
            out.push({
              type: "element",
              tagName: "span",
              properties: { className: ["dollar"] },
              children: [{ type: "text", value: "$" }],
            });
          }
          if (part) out.push({ type: "text", value: part });
        });
      } else {
        out.push(child);
      }
    }
    node.children = out;
  };
  return (tree) => walk(tree);
}
