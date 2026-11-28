# Neko AI — сайт

Статичний сайт (без сервера). Потужність бере з ПК відвідувача (Ollama), ніхто не користується твоїм комп’ютером. Ключів у коді немає.

## Запуск локально
Двічі клікни `index.html` або: `python -m http.server 8000` → http://localhost:8000
(Для голосу краще через http://localhost, а не file://.)

## Безкоштовний хостинг
- **Netlify Drop**: app.netlify.com/drop → перетягни цю папку.
- **GitHub Pages**: завантаж файли в репозиторій → Settings → Pages.

## Щоб Неко думала на ПК користувача
1. Встановити Ollama (ollama.com/download).
2. Windows: Win+R → `cmd` → `setx OLLAMA_ORIGINS "*"` → перезапустити Ollama.
3. На сайті: ⚙ → «Перевірити з’єднання», потім 📦 Моделі → «Завантажити все».
Без Ollama працюють «☁ Gemini» (свій безкоштовний ключ) і «🌐 Онлайн».

Голос і мікрофон: Chrome/Edge. Safari блокує запити до localhost.
