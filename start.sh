#!/bin/bash
# Jalankan EbexAI di komputer sendiri: http://localhost:3001 (halaman dan API).
set -e
cd "$(dirname "$0")"

if [ ! -f .env ]; then
    echo "File .env belum ada. Isi dengan: GROQ_API_KEY=kunci_groq_kamu"
    exit 1
fi

[ -d node_modules ] || npm install
exec npm start
