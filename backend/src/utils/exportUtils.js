/*
 * Copyright (C) 2026 Irwin
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */

// ------------------------------------------------------------
// Utilitaires EXPORT / IMPORT de bibliothèques (JSON + CSV) :
//   - toCsv()    : sérialisation d'un tableau d'objets en CSV RFC 4180
//                  (guillemets, virgules et retours à la ligne protégés —
//                  compatible Excel / Google Sheets / LibreOffice Calc).
//   - zipStore() : assemblage d'une archive ZIP « STORE » (sans compression)
//                  en pur Node.js — aucune dépendance externe. Le ZIP est le
//                  conteneur des fichiers CSV de l'export (structures
//                  hiérarchiques : disques, BD, artistes, séries).
// ------------------------------------------------------------

/** Formate une valeur pour une cellule CSV (dates PostgreSQL -> YYYY-MM-DD). */
function csvValue(value) {
  if (value == null) return '';
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return '';
    // toISOString() renvoie le minuit UTC exact de la DATE stockée :
    // le slice(0, 10) est fidèle (même pattern que toIsoDate des contrôleurs).
    return value.toISOString().slice(0, 10);
  }
  return String(value);
}

/** Échappe une cellule CSV (RFC 4180 : guillemets doublés, champs cités). */
function csvEscape(value) {
  const s = csvValue(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Sérialise un tableau d'objets en CSV.
 * @param {Array<object>} rows    lignes (objets)
 * @param {Array<{key: string, header?: string}>} columns colonnes : clé de
 *        l'objet + en-tête (défaut : la clé elle-même — les en-têtes sont
 *        volontairement identiques aux cibles du mapping d'import CSV, ce qui
 *        rend l'export -> édition tableur -> import parfaitement réversible).
 * @returns {string} document CSV (terminateur CRLF, compatible Excel).
 */
function toCsv(rows, columns) {
  const lines = [columns.map((c) => csvEscape(c.header || c.key)).join(',')];
  for (const row of rows || []) {
    lines.push(columns.map((c) => csvEscape(row ? row[c.key] : null)).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

// ------------------------------------------------------------
// ZIP « STORE » (méthode de compression 0 — aucun algorithme requis)
// ------------------------------------------------------------

let crcTable = null;

/** Table CRC-32 (polynôme 0xEDB88320, inverse) — calculée une seule fois. */
function getCrcTable() {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  return crcTable;
}

/** CRC-32 d'un Buffer (requis par les en-têtes ZIP). */
function crc32(buf) {
  const table = getCrcTable();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Horodatage DOS (date + heure) pour les en-têtes ZIP. */
function dosDateTime(d = new Date()) {
  const year = Math.max(1980, d.getFullYear());
  const time =
    (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = (((year - 1980) & 0x7f) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/**
 * Assemble une archive ZIP (méthode STORE, sans compression) en mémoire.
 * @param {Array<{name: string, data: Buffer}>} files fichiers de l'archive
 *        (noms ASCII courts — les CSV exportés : vinyls.csv, comics.csv…).
 * @returns {Buffer} archive ZIP complète, prête à être envoyée en réponse.
 */
function zipStore(files) {
  const { time, date } = dosDateTime();
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const crc = crc32(data);

    // --- En-tête de fichier local (PK\x03\x04) ---
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4);         // version nécessaire (2.0)
    local.writeUInt16LE(0x0800, 6);     // flags : nom en UTF-8
    local.writeUInt16LE(0, 8);          // méthode : STORE (aucune compression)
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); // taille compressée (= brute)
    local.writeUInt32LE(data.length, 22); // taille brute
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);            // longueur champ extra

    chunks.push(local, nameBuf, data);

    // --- Entrée du répertoire central (PK\x01\x02) ---
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); // signature
    entry.writeUInt16LE(20, 4);         // version qui a créé l'entrée
    entry.writeUInt16LE(20, 6);         // version nécessaire
    entry.writeUInt16LE(0x0800, 8);     // flags UTF-8
    entry.writeUInt16LE(0, 10);         // méthode STORE
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    // extra (30) / commentaire (32) / disque (34) / attributs internes (36) : 0
    entry.writeUInt32LE(0, 38);         // attributs externes
    entry.writeUInt32LE(offset, 42);    // décalage de l'en-tête local
    central.push(Buffer.concat([entry, nameBuf]));

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(central);
  // --- Enregistrement de fin du répertoire central (PK\x05\x06) ---
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);                  // disque courant
  eocd.writeUInt16LE(0, 6);                  // disque du répertoire central
  eocd.writeUInt16LE(files.length, 8);       // entrées (disque)
  eocd.writeUInt16LE(files.length, 10);      // entrées (total)
  eocd.writeUInt32LE(centralBuf.length, 12); // taille du répertoire central
  eocd.writeUInt32LE(offset, 16);            // décalage du répertoire central
  eocd.writeUInt16LE(0, 20);                 // longueur du commentaire

  return Buffer.concat([...chunks, centralBuf, eocd]);
}

module.exports = { toCsv, zipStore };
