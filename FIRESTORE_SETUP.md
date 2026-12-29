# Memasang aturan database (Firestore)

Aturan akses ada di file `firestore.rules`. Mengubah file itu tidak otomatis mengubah database, jadi harus dipasang di Firebase Console.

1. Buka https://console.firebase.google.com/ dan pilih project `ebex-7fc7b`.
2. Buka **Firestore Database**, lalu tab **Rules**.
3. Salin seluruh isi `firestore.rules` dan tempel di editor.
4. Tekan **Publish**, tunggu beberapa detik.
5. Buka dashboard admin dan pastikan data tampil.

## Isi aturannya

- Semua akses harus login.
- Pengguna hanya bisa membaca dan mengubah data serta chat miliknya sendiri.
- Akun admin, yaitu email yang tertulis di `firestore.rules`, bisa membaca data semua pengguna untuk dashboard.

Kalau muncul "Missing or insufficient permissions", pasang ulang aturan ini. Jangan melonggarkannya supaya semua orang bisa membaca, karena data semua pengguna akan terbuka.
