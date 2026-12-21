const anyCampus = '不限校区'
module.exports = {
  photoKB: 240,
  photoPart: 80 * 1024, // Base64 字符数，含请求外层仍低于 100 KB
  categories: ['生活互助', '学习交流', '失物招领', '物品借用', '组队搭子', '校园问答', '活动协助', '其他求助'],
  // 草稿按下标保存校区，新选项追加在末尾，保留旧草稿的选择。
  anyCampus, campuses: ['仙溪校区', '江湾校区', '河滨路校区', anyCampus],
  gratitude: ['谢谢你的热心帮助', '回应很及时', '耐心又靠谱', '帮了我大忙'],
  faces: {"lion":"小醒狮","tabby":"围巾橘猫","bunny":"草莓兔","panda":"读书熊猫","duck":"元气鸭","capybara":"橘子水豚","puppy":"耳机小狗","redpanda":"围巾小熊猫","kitten":"发芽黑猫"},
  policy: '2026-12-12.3'
}
