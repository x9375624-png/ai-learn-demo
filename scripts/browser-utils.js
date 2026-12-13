import assert from 'node:assert/strict';
export async function assertButtonContrast(button) {
  await button.hover();
  const ratio = await button.evaluate(element => {
    function luminance(cssColor) {
      const rgb = cssColor.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
        const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      });
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    }
    const background = luminance(getComputedStyle(element).backgroundColor);
    const foreground = luminance(getComputedStyle(element.querySelector('[data-ui~="button-label"]')).color);
    return (Math.max(background, foreground) + .05) / (Math.min(background, foreground) + .05);
  });
  assert.ok(ratio >= 4.5, `Hovered selected control needs readable text contrast; got ${ratio.toFixed(2)}:1`);
}
