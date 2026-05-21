# פריסה אונליין מלאה

כדי שאנשים ייכנסו מהדפדפן בלי להוריד אפליקציה, צריך להריץ את TeraCloud על שרת אינטרנט. ה-EXE כבר לא רלוונטי למשתמשים; הוא היה רק דרך להריץ שרת מהמחשב שלך.

## מה צריך

- שרת ענן / VPS / שירות שמריץ Docker.
- דיסק קבוע לנתונים. בלי דיסק קבוע, קבצים עלולים להימחק באתחול מחדש.
- כתובת HTTPS ציבורית, למשל `https://cloud.example.com`.

## הרצה עם Docker

בתיקיית הפרויקט:

```powershell
docker build -t teracloud .
docker run -d --name teracloud -p 8787:8787 -v teracloud-data:/data -e PUBLIC_URL=https://your-domain.example teracloud
```

אחר כך פותחים:

```text
http://SERVER_IP:8787
```

בשרת אמיתי עדיף לשים Reverse Proxy כמו Caddy / Nginx כדי לקבל HTTPS ודומיין.

## משתני סביבה

```text
PORT=8787
HOST=0.0.0.0
TERA_CLOUD_DATA=/data
PUBLIC_URL=https://your-domain.example
```

`TERA_CLOUD_DATA` הוא המקום שבו נשמרים המשתמשים והקבצים. בפריסה אונליין הוא חייב להיות על דיסק קבוע.

## פריסה לשירות ענן עם Docker

אם השירות תומך ב-Docker:

1. העלה את התיקייה הזו ל-GitHub.
2. צור Web Service חדש מה-Repository.
3. בחר Docker.
4. הוסף דיסק קבוע שמחובר ל-`/data`.
5. הוסף משתנה סביבה:

```text
TERA_CLOUD_DATA=/data
```

6. אחרי הפריסה, הגדר:

```text
PUBLIC_URL=https://your-public-url
```

## חשוב לפני שימוש אמיתי

הגרסה הזאת היא MVP. לפני אחסון קבצים חשובים באינטרנט כדאי להוסיף:

- HTTPS חובה.
- הגבלת הרשמה או הזמנות.
- גיבוי אוטומטי.
- אחסון Object Storage כמו S3 / Backblaze B2 / Cloudflare R2 עבור טרה-בייטים אמיתיים.
- הצפנה חזקה יותר וניהול סשנים קבוע במסד נתונים.
