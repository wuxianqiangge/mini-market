// Targeted source check only; Developer Tools remains the WXML compiler.
function validateWxmlExpressions(source, file) {
  for (const match of source.matchAll(/\{\{[\s\S]*?\}\}/g)) {
    let quote = null;
    for (let i = 2; i < match[0].length - 2; i += 1) {
      const char = match[0][i];
      if (quote) {
        if (char === '\\') i += 1;
        else if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '&' && /^&(?:amp|lt|gt);/.test(match[0].slice(i))) {
        const line = source.slice(0, match.index + i).split('\n').length;
        throw new Error(`${file}:${line}: XML-escaped operator in WXML expression; use raw &&, < or >.`);
      }
    }
  }
}

module.exports = { validateWxmlExpressions };
