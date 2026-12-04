import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UI_BRAND,
  UI_DIVIDER,
  uiBullets,
  uiCard,
  uiChip,
  uiField,
  uiHeader,
  uiNumbered,
  uiSection,
  uiSteps,
  uiTip,
} from '../src/services/support/support-ui.js';

test('uiHeader: dòng thương hiệu + tiêu đề + blockquote mô tả', () => {
  const text = uiHeader('👤 <b>XÁC MINH</b>', 'Bước 1/3');
  assert.ok(text.startsWith(UI_BRAND));
  assert.ok(text.includes('👤 <b>XÁC MINH</b>'));
  assert.ok(text.includes('<blockquote>Bước 1/3</blockquote>'));

  const noSubtitle = uiHeader('Tiêu đề');
  assert.equal(noSubtitle.includes('<blockquote>'), false);
});

test('uiSteps: thanh tiến trình dạng khối và kẹp giá trị', () => {
  assert.equal(uiSteps(2, 3, 'Danh tính'), '▰▰▱ <b>2/3</b> · Danh tính');
  assert.equal(uiSteps(0, 3, 'Bắt đầu'), '▱▱▱ <b>0/3</b> · Bắt đầu');
  assert.equal(uiSteps(9, 3, 'Quá'), '▰▰▰ <b>3/3</b> · Quá');
  assert.equal(uiSteps(-2, 3, 'Âm'), '▱▱▱ <b>0/3</b> · Âm');
});

test('uiCard/uiChip/uiTip/uiSection: đúng thẻ HTML Telegram', () => {
  assert.equal(uiCard(['A', '', null, 'B']), '<blockquote>A\nB</blockquote>');
  assert.equal(uiChip('ok', 'Hoạt động'), '🟢 <b>Hoạt động</b>');
  assert.equal(uiChip('warn', 'Chờ'), '🟡 <b>Chờ</b>');
  assert.equal(uiChip('bad', 'Lỗi'), '🔴 <b>Lỗi</b>');
  assert.equal(uiChip('info', 'Mới'), '🔵 <b>Mới</b>');
  assert.equal(uiTip('Ghi chú'), '<i>💡 Ghi chú</i>');
  assert.equal(uiSection('Mục'), '<b>Mục</b>');
  assert.equal(uiField('👤', 'Nhân viên', 'An'), '👤 <b>Nhân viên</b> · An');
  assert.equal(UI_DIVIDER.length > 0, true);
});

test('uiBullets/uiNumbered: bỏ dòng rỗng và đánh số đúng', () => {
  assert.equal(uiBullets(['A', '', 'B']), '• A\n• B');
  assert.equal(uiNumbered(['A', null, 'B']), '1. A\n2. B');
});
