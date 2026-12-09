export function keyboardClock({ first, last, intermediate }) {
  if (!last) {
    const offset = first.sourceUs - first.keyboardUs;
    return { rate: 1, at: (us) => Math.round(us + offset) };
  }
  if (!intermediate?.length) {
    const span = last.keyboardUs - first.keyboardUs;
    const elapsed = last.sourceUs - first.sourceUs;
    return {
      rate: elapsed / span,
      at: (us) => Math.round(first.sourceUs + (us - first.keyboardUs) * elapsed / span),
    };
  }

  const points = [first, ...intermediate, last];
  const meanKeyboard = points.reduce((sum, point) => sum + point.keyboardUs, 0) / points.length;
  const meanSource = points.reduce((sum, point) => sum + point.sourceUs, 0) / points.length;
  let covariance = 0;
  let variance = 0;
  for (const point of points) {
    const difference = point.keyboardUs - meanKeyboard;
    covariance += difference * (point.sourceUs - meanSource);
    variance += difference ** 2;
  }
  const rate = covariance / variance;
  return { rate, at: (us) => Math.round(meanSource + (us - meanKeyboard) * rate) };
}
