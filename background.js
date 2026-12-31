const PAGE_URL = 'https://www.boc.cn/sourcedb/whpjSearch/index.html';

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: PAGE_URL });
});
