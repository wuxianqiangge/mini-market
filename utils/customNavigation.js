// Keep custom page content below WeChat's native menu capsule (values in px).
function customNavigation() {
  const api = typeof wx === 'undefined' ? null : wx;
  let windowInfo = {};
  let capsule = null;

  if (api) {
    try {
      windowInfo = typeof api.getWindowInfo === 'function' ? api.getWindowInfo() || {} : {};
    } catch (error) {
      windowInfo = {};
    }
    if (!(Number(windowInfo.statusBarHeight) > 0)) {
      try {
        windowInfo = typeof api.getSystemInfoSync === 'function' ? api.getSystemInfoSync() || windowInfo : windowInfo;
      } catch (error) {
        // Older clients and preview environments may not expose system info.
      }
    }
    try {
      capsule = typeof api.getMenuButtonBoundingClientRect === 'function' ? api.getMenuButtonBoundingClientRect() : null;
    } catch (error) {
      capsule = null;
    }
  }

  const reportedStatus = Number(windowInfo.statusBarHeight);
  const statusBarHeight = Number.isFinite(reportedStatus) && reportedStatus > 0 ? reportedStatus : 20;
  const capsuleBottom = capsule && Number(capsule.bottom);
  const safeTop = Number.isFinite(capsuleBottom) && capsuleBottom > statusBarHeight
    ? Math.ceil(capsuleBottom + 12)
    : Math.ceil(statusBarHeight + 44 + 12);
  const windowWidth = Number(windowInfo.windowWidth);
  const capsuleLeft = capsule && Number(capsule.left);
  const safeRight = Number.isFinite(windowWidth) && Number.isFinite(capsuleLeft) && capsuleLeft > 0 && capsuleLeft < windowWidth
    ? Math.ceil(windowWidth - capsuleLeft + 12)
    : 0;

  const navTop=Number(capsule?.top)>0?Number(capsule.top):statusBarHeight+6;
  const navHeight=Number(capsule?.height)>0?Number(capsule.height):32;
  return { safeTop, safeRight, navTop, navHeight, titleInset:Math.max(safeRight,16) };
}

module.exports = customNavigation;
