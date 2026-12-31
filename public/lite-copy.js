// Optional ES5 enhancement for old Android WebViews, including plain HTTP origins.
(function () {
  'use strict';
  var blocks = document.querySelectorAll('.copy');
  function enable(block) {
    var button = block.querySelector('button');
    var area = block.querySelector('textarea');
    var label = button.textContent, timer;
    button.removeAttribute('hidden');
    button.onclick = function () {
      var copied = false;
      try {
        area.focus();
        area.select();
        area.setSelectionRange(0, area.value.length);
        copied = document.execCommand('copy');
      } catch (ignore) { /* Keep the text available for long-press copying. */ }
      button.textContent = copied ? '已复制' : '请长按复制';
      clearTimeout(timer);
      timer = setTimeout(function () { button.textContent = label; }, 2200);
    };
  }
  for (var i = 0; i < blocks.length; i++) enable(blocks[i]);
}());
