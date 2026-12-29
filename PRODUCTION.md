# Menayangkan EbexAI

| Bagian | Tempat | Cara memperbarui |
|---|---|---|
| Situs `ebex.chat` | GitHub Pages dari branch `main` | `git push` |
| API `api.ebex.chat` | Docker Compose di server, lewat Cloudflare Tunnel | `deploy/deploy.sh` |
| Aturan database | Firebase Console | Lihat [FIRESTORE_SETUP.md](FIRESTORE_SETUP.md) |

Jangan menulis alamat server atau kunci apa pun di repo ini. Repo ini publik.

## 1. Situs

```bash
npm test
git push origin main
```

GitHub Pages butuh sekitar satu sampai beberapa menit untuk menerbitkan.

### Cache Cloudflare

Cloudflare menyimpan file `.js` dan `.css`, termasuk hasil "tidak ditemukan", selama 4 jam per alamat.

- Kalau `app.js`, `styles.css`, atau file yang diimpor berubah, ganti tanda `?v=` di `index.html` dan `app.js`, lalu naikkan nama `CACHE` di `sw.js`.
- **Jangan membuka alamat `?v=` yang baru sebelum GitHub Pages selesai terbit.** Kalau dibuka terlalu cepat, file lama tersimpan di alamat baru itu selama 4 jam.
- Untuk mengecek apakah sudah terbit, pakai alamat sekali pakai seperti `https://ebex.chat/app.js?probe=12345` dan bandingkan isinya dengan file lokal.

## 2. API

Perubahan harus sudah di-commit, karena skrip mengirim isi commit terakhir.

```bash
EBEX_VPS=user@alamat-server bash deploy/deploy.sh
curl https://api.ebex.chat/api/health      # {"ok":true}
```

Hanya untuk pemasangan pertama, di server harus sudah ada `~/ebexai/.env` berisi `GROQ_API_KEY`, dan folder `~/ebexai/tunnel/` berisi konfigurasi Cloudflare Tunnel.

## Pengaturan lewat `.env` server

Semuanya boleh dikosongkan kecuali `GROQ_API_KEY`.

| Nama | Gunanya |
|---|---|
| `GROQ_MODELS` | Daftar model chat, dipisah koma |
| `GROQ_VISION_MODEL` | Model untuk foto |
| `GROQ_TRANSCRIBE_MODEL` | Model untuk suara ke teks |
| `ALLOWED_ORIGINS` | Alamat situs yang boleh memanggil API |
| `RATE_PER_IP`, `RATE_PER_USER`, `DAILY_PER_USER` | Batas pesan |
| `GUEST_DAILY_PER_IP`, `GUEST_DAILY_TOTAL` | Batas pesan tamu |

Batas pencarian dan suara punya nama serupa, lihat bagian awal `createApp` di `server.js`. Hitungan batas disimpan di memori, jadi mulai dari nol lagi setiap server dinyalakan ulang.
