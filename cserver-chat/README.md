# CServer Chat

A real-time chat that looks like a ServiceNow "Background Script" page. The black editor and the History / Output / Records tabs are decorative. The **CServer** tab in the sidebar is the chat.

## Run it

1. `npm install`
2. Copy `.env.example` to `.env` and fill in MongoDB and Cloudinary values.
3. Five users are created automatically on first start: `admin`, `alice`, `bob`, `carol`, `dave`. Add more with `npm run seed -- name1 name2`.
4. `npm start`, then open http://localhost:3000

## Pages

| Page | Path | What it is |
|---|---|---|
| Background Script (general chat) | `http://localhost:3000/` | Chat in the sidebar CServer tab |
| Business Rule R_10 (general + personal chat) | `http://localhost:3000/business-rule` | Open the **Actions** tab, tick **Add message**, pick General or a user |

Both pages share the same login (log in on one and the other follows). Personal messages are only visible to the two people in them. On the live server, replace `http://localhost:3000` with your domain.

## How it works

- **Login**: type a user name at the top left and press Connect. Unknown names get an inline error; the server keeps running.
- **Chat**: Socket.io broadcasts every message to everyone online. Messages are stored in MongoDB.
- **Files**: the paperclip uploads any file type (max 10 MB) to Cloudinary. Images show inline, PDFs and other files show as download cards.
- **Images / PDFs**: sub-tabs inside CServer list everything shared, newest first, and refresh when someone shares a new file.

## Extras

- Eye icon in the user name field shows or hides the name.
- Double tap (or double click) a message to copy its text. Messages with only a file copy the file link.
- The download button on images, PDFs and files saves them straight to your device.

## Customize the green dot and Log out button

- Position, size and colour: edit the `CUSTOMIZE HERE` block at the top of `public/style.css`.
- Behaviour (start hidden, remember state, hide after login, Alt+H shortcut): edit the `UI` block at the top of `public/app.js`.

## Notes

- If Cloudinary blocks PDF links, enable "Allow delivery of PDF and ZIP files" in Cloudinary Settings > Security.
- To rename the CServer tab, edit the `data-tab="cserver"` button text in `public/index.html`.
- Set a long random `JWT_SECRET` before deploying.
