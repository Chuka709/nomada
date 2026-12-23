// Утсанд тоон гар гаргана. Template хуулахгүйн тулд шинж чанарыг эндээс нэмнэ; ажиллахгүй байсан ч нэвтрэлт хэвийн.
document.addEventListener('DOMContentLoaded', () => {
  const pin = document.getElementById('password');
  if (pin) {
    pin.inputMode = 'numeric';
    pin.maxLength = 6;
  }
});
