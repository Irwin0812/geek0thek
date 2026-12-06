/*
 * Copyright (C) 2026 Irwin
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import QRCode from 'qrcode'
import { api } from '../services/api.js'
import { useAuth } from '../App.jsx'
import Avatar, { AvatarCropModal, revokePreviewUrl } from '../components/Avatar.jsx'
import PasswordInput from '../components/PasswordInput.jsx'

// « H » et « F » restent des libellés universels (une lettre) ;
// « O » est traduit ici via t('profile.genderOther').
const GENDERS = ['H', 'F', 'O']

// Contrôles client des images de profil (le backend refait les mêmes
// vérifications ; ces messages s'affichent immédiatement, avant l'envoi)
const AVATAR_ACCEPTED = {
  'image/jpeg': 'JPG',
  'image/png': 'PNG',
  'image/webp': 'WEBP',
  'image/gif': 'GIF',
}
const AVATAR_MAX_MB = 10

function validateAvatarFile(file, t) {
  if (!AVATAR_ACCEPTED[file.type]) {
    return t('profile.formatNotAccepted', { type: file.type || 'inconnu' })
  }
  if (file.size > AVATAR_MAX_MB * 1024 * 1024) {
    return t('profile.fileTooLarge', {
      size: (file.size / 1024 / 1024).toFixed(1),
      max: AVATAR_MAX_MB,
    })
  }
  return null
}

const EMPTY_FORM = {
  lastName: '',
  firstName: '',
  email: '',
  login: '',
  phone: '',
  bio: '',
  gender: '',
  birthDate: '',
  address: '',
  country: '',
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
}

export default function Profile() {
  const { t } = useTranslation()
  const { user, refresh } = useAuth()
  const [form, setForm] = useState(EMPTY_FORM)
  const [avatar, setAvatar] = useState(null) // { url } — avatar actuel
  const [avatarFile, setAvatarFile] = useState(null) // { url, file } — nouveau fichier choisi
  const [avatarRemoving, setAvatarRemoving] = useState(false)
  const [avatarError, setAvatarError] = useState('')
  const [cropOpen, setCropOpen] = useState('') // URL en cours d'ajustement ('' = fermé)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const fileInput = useRef(null)
  // Valeurs initiales chargées depuis le backend (référentiel du bouton
  // « Annuler ») : re-synchronisé à chaque chargement et à chaque
  // enregistrement réussi.
  const initialSnapshot = useRef(null)
  // Référence directe sur le champ « Mot de passe actuel » : permet de le
  // vider au DOM (et non seulement dans l'état React) pour contrer
  // l'auto-remplissage navigateur / gestionnaire de mots de passe.
  const currentPasswordInput = useRef(null)

  // Vide le champ « Mot de passe actuel » : état React + valeur DOM réelle.
  // Ne lui assigne JAMAIS une valeur issue d'un autre champ ou du backend.
  const clearCurrentPassword = useCallback(() => {
    setForm((f) => (f.currentPassword === '' ? f : { ...f, currentPassword: '' }))
    if (currentPasswordInput.current) currentPasswordInput.current.value = ''
  }, [])

  useEffect(() => {
    api.users
      .me()
      .then(({ user }) => {
        const initialForm = {
          lastName: user.lastName || '',
          firstName: user.firstName || '',
          email: user.email || '',
          login: user.login || '',
          phone: user.phone || '',
          bio: user.bio || '',
          gender: user.gender || '',
          birthDate: user.birthDate ? String(user.birthDate).slice(0, 10) : '',
          address: user.address || '',
          country: user.country || '',
          currentPassword: '',
          newPassword: '',
          confirmPassword: '',
        }
        const initialAvatar = { url: user.avatarUrl || null }
        setForm(initialForm)
        // À l'ouverture de la page : le champ « Mot de passe actuel » est
        // TOUJOURS vide (état + DOM), jamais pré-rempli par le navigateur.
        clearCurrentPassword()
        setAvatar(initialAvatar)
        // État 2FA (users.totp_enabled) : référentiel de la section « Sécurité ».
        setTotpEnabled(Boolean(user.totpEnabled))
        initialSnapshot.current = { form: initialForm, avatarValue: initialAvatar }
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  // Nettoyage au DÉMONTAGE uniquement : URLs en cours (ref actualisé à
  // chaque rendu, lu par cet effet à dépendances vides). Chaque object URL
  // a UN point de révocation unique à son remplacement/retrait — ceci
  // n'attrape que ce qui est resté en vie (page quittée en plein
  // aperçu). revokePreviewUrl : blob: uniquement, jamais de double-révocation.
  const cleanupRef = useRef({ avatarFile: null, cropOpen: '' })
  cleanupRef.current = { avatarFile, cropOpen }
  useEffect(
    () => () => {
      const { avatarFile: f, cropOpen: c } = cleanupRef.current
      if (c && c.url) revokePreviewUrl(c.url)
      if (f) revokePreviewUrl(f.url)
    },
    [],
  )

  const flash = (msg) => {
    setToast(msg)
    setTimeout(() => setToast(''), 3500)
  }

  // ------------------------------------------------------------
  // 2FA (Google Authenticator / TOTP) — optionnelle, gérée ici.
  //   - totpEnabled : état courant (users.totp_enabled, via le profil).
  //   - totpSetup   : { secret, otpauthUri, qr } — clé en cours de
  //     configuration (QR généré côté client depuis l'URI otpauth://).
  //   - totpCode    : code à 6 chiffres saisi pour activer la 2FA.
  //   - totpError / totpBusy : erreurs / état d'envoi de la section.
  // ------------------------------------------------------------
  const [totpEnabled, setTotpEnabled] = useState(Boolean(user && user.totpEnabled))
  const [totpSetup, setTotpSetup] = useState(null) // { secret, otpauthUri, qr }
  const [totpCode, setTotpCode] = useState('')
  const [totpError, setTotpError] = useState('')
  const [totpBusy, setTotpBusy] = useState(false)

  // QR code généré CÔTÉ CLIENT depuis l'URI otpauth:// — aucune dépendance
  // réseau, donc AUCUNE URL d'image pointant vers localhost / un port backend
  // (cause classique du QR « cassé » en production via le domaine public) :
  // le <img> reçoit une Data URI autonome (data:image/png;base64,…), injectée
  // directement dans `src`. Robustesse en production (reverse proxy, CSP,
  // canvas restreint) :
  //   1) PNG via canvas (toDataURL) — rendu net, scannable partout ;
  //   2) repli SVG (toString) si le canvas échoue ou renvoie une chaîne vide —
  //      toujours une Data URI, jamais un chemin relatif vers un hôte local ;
  //   3) en cas d'échec total : message d'erreur VISIBLE (plus de QR « vide »
  //      silencieux) — la clé secrète reste affichable pour la saisie manuelle.
  useEffect(() => {
    if (!totpSetup || !totpSetup.otpauthUri) return
    let cancelled = false
    const opts = { width: 180, margin: 1, errorCorrectionLevel: 'M' }
    const apply = (qr) => {
      if (!cancelled && qr) setTotpSetup((s) => (s ? { ...s, qr } : s))
    }
    const svgDataUri = (svg) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`

    QRCode.toDataURL(totpSetup.otpauthUri, opts)
      .then((png) => (png && png.startsWith('data:image/') ? png : null))
      .catch(() => null)
      .then(async (png) => {
        if (png) return apply(png)
        const svg = await QRCode.toString(totpSetup.otpauthUri, opts)
        if (svg) return apply(svgDataUri(svg))
        if (!cancelled) setTotpError(t('profile.totpQrError'))
      })
      .catch(() => {
        if (!cancelled) setTotpError(t('profile.totpQrError'))
      })

    return () => { cancelled = true }
  }, [totpSetup && totpSetup.otpauthUri])

  const startTotpSetup = async () => {
    setTotpError('')
    setTotpBusy(true)
    try {
      const { secret, otpauthUri } = await api.totp.setup()
      setTotpSetup({ secret, otpauthUri, qr: null })
    } catch (err) {
      setTotpError(err.message)
    } finally {
      setTotpBusy(false)
    }
  }

  const enableTotp = async () => {
    setTotpError('')
    if (!totpCode || totpCode.length !== 6) {
      setTotpError(t('profile.totpCodeRequired'))
      return
    }
    setTotpBusy(true)
    try {
      await api.totp.enable(totpCode)
      setTotpEnabled(true)
      setTotpSetup(null)
      setTotpCode('')
      flash(t('profile.totpEnabledToast'))
    } catch (err) {
      setTotpError(err.message)
    } finally {
      setTotpBusy(false)
    }
  }

  const disableTotp = async () => {
    setTotpError('')
    setTotpBusy(true)
    try {
      await api.totp.disable()
      setTotpEnabled(false)
      setTotpSetup(null)
      setTotpCode('')
      flash(t('profile.totpDisabledToast'))
    } catch (err) {
      setTotpError(err.message)
    } finally {
      setTotpBusy(false)
    }
  }

  // « Annuler » du formulaire : revient aux valeurs initiales (chargées du
  // backend) — même comportement que le bouton du modal de modification
  // d'un autre utilisateur (AdminUsers). Le fichier d'avatar en cours est
  // révoqué PROPREMENT ici (un seul point de révocation par object URL) ;
  // l'object URL de la fenêtre d'ajustement est, elle, révoquée par cancelCrop.
  const resetForm = () => {
    if (saving) return
    setError('')
    if (initialSnapshot.current) {
      const snapshot = initialSnapshot.current
      setForm({ ...snapshot.form })
      setAvatar(snapshot.avatarValue)
    }
    // « Annuler » : le champ « Mot de passe actuel » revient à vide.
    clearCurrentPassword()
    if (avatarFile) {
      revokePreviewUrl(avatarFile.url)
      setAvatarFile(null)
    }
    // Fenêtre d'ajustement ouverte : fermeture simple (sa propre révoke).
    if (cropOpen && cropOpen.url) cancelCrop()
    setAvatarRemoving(false)
    setAvatarError('')
    if (fileInput.current) fileInput.current.value = ''
  }

  const set = (key) => (e) =>
    setForm((f) => ({
      ...f,
      [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value,
    }))

  const onAvatarFile = (e) => {
    const file = e.target.files && e.target.files[0]
    e.target.value = '' // permet de re-sélectionner le même fichier
    if (!file) return
    setAvatarError('')
    const problem = validateAvatarFile(file, t)
    if (problem) {
      setAvatarError(problem)
      return
    }
    // Le nouveau fichier DEVIENT la preview immédiatement (il sera
    // enregistré tel quel si la fenêtre d'ajustement est annulée).
    // L'ancienne preview (déjà affichée/rendue) est libérée ici.
    if (avatarFile) revokePreviewUrl(avatarFile.url)
    const objectUrl = URL.createObjectURL(file)
    setAvatarFile({ url: objectUrl, file })
    setAvatarRemoving(false)
    // La fenêtre d'ajustement reçoit une object URL DÉDIÉE, jamais celle
    // de la preview : une annulation ne peut pas casser l'aperçu.
    setCropOpen({ url: URL.createObjectURL(file), file })
  }

  // « Ajuster / recentrer » sur l'avatar DÉJÀ enregistré (pas de File en
  // main) : on recadre l'image servie (fetch depuis le cache du navigateur).
  const openExistingCrop = () => {
    const current = avatar && avatar.url ? avatar.url : null
    if (!current) return
    setCropOpen({ url: current, existingUrl: current, existingName: current.split('/').pop() || 'avatar.jpg' })
  }

  // Fermeture de la fenêtre d'ajustement — unique point de révocation de
  // sa object URL :
  //  - appel simple (Échap / « Annuler » / voile) -> révocation immédiate
  //    (revokePreviewUrl : no-op automatique sur l'URL http d'un avatar
  //    existant, jamais de double révocation) ;
  //  - appelé AVEC fonction (après « Valider le cadrage ») -> la fermeture
  //    est déléguée à onAdjust, seul habilité à poser l'état final.
  const cancelCrop = (nextOnClose = null) => {
    if (typeof nextOnClose === 'function') {
      nextOnClose()
      return
    }
    const { url } = cropOpen
    setCropOpen('')
    if (url) revokePreviewUrl(url)
  }

  // Fenêtre d'ajustement validée : le fichier recadré DEVIENT la preview
  // (nouvelle object URL — l'image réellement recadrée, plus de preview
  // obsolète montrant le fichier brut). L'URL de la fenêtre est révoquée
  // (no-op si c'est l'URL http de l'avatar existant) ; l'ancienne URL de
  // preview (déjà affichée/rendue) est libérée.
  const onAdjustAvatar = (croppedFile) => {
    const { url } = cropOpen
    const previous = avatarFile
    setCropOpen('')
    if (url) revokePreviewUrl(url)
    if (previous) revokePreviewUrl(previous.url)
    setAvatarFile({ url: URL.createObjectURL(croppedFile), file: croppedFile })
    setAvatarRemoving(false)
    setAvatarError('')
  }

  // « Annuler le nouveau fichier » : révocation PROPRE de l'URL de la
  // preview ICI (un seul point de révocation par object URL — l'effet de
  // démontage, qui lit cleanupRef, ne la voit plus : jamais de double-
  // révocation), sinon on marque l'avatar existant comme « à supprimer »
  // (confirmé à l'enregistrement).
  const removeAvatarFile = () => {
    if (avatarFile) {
      revokePreviewUrl(avatarFile.url)
      setAvatarFile(null)
    } else {
      setAvatarRemoving(!avatarRemoving)
    }
    setAvatarError('')
    if (fileInput.current) fileInput.current.value = ''
  }

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (form.newPassword && form.newPassword !== form.confirmPassword) {
      setError(t('profile.passwordMismatch'))
      return
    }
    setSaving(true)
    try {
      // Un fichier d'avatar (ou sa suppression) => envoi multipart, sinon JSON simple.
      let payload
      if (avatarFile || avatarRemoving) {
        payload = new FormData()
        payload.append('lastName', form.lastName.trim())
        payload.append('firstName', form.firstName.trim())
        payload.append('email', form.email.trim())
        payload.append('login', form.login.trim())
        payload.append('phone', form.phone.trim())
        payload.append('bio', form.bio.trim())
        payload.append('gender', form.gender)
        payload.append('birthDate', form.birthDate)
        payload.append('address', form.address.trim())
        payload.append('country', form.country.trim())
        if (avatarFile) payload.append('avatar', avatarFile.file)
        if (avatarRemoving) payload.append('removeAvatar', 'true')
        if (form.newPassword) {
          // Le backend exige le mot de passe actuel pour tout changement de mot de passe
          payload.append('currentPassword', form.currentPassword)
          payload.append('newPassword', form.newPassword)
        }
      } else {
        payload = {
          lastName: form.lastName.trim(),
          firstName: form.firstName.trim(),
          email: form.email.trim(),
          login: form.login.trim(),
          phone: form.phone.trim() || null,
          bio: form.bio.trim() || null,
          gender: form.gender || null,
          birthDate: form.birthDate || null,
          address: form.address.trim() || null,
          country: form.country.trim() || null,
        }
        if (form.newPassword) {
          payload.currentPassword = form.currentPassword
          payload.newPassword = form.newPassword
        }
      }

      const { user } = await api.users.updateMe(payload)
      await refresh()
      const hadAvatarFile = Boolean(avatarFile)
      if (avatarFile) {
        revokePreviewUrl(avatarFile.url)
        setAvatarFile(null)
      }
      setAvatarRemoving(false)
      setAvatarError('')
      if (fileInput.current) fileInput.current.value = ''
      setAvatar({ url: user.avatarUrl || null })
      // Ré-synchronisation de la référence du bouton « Annuler » sur les
      // valeurs maintenant enregistrées (updates fonctionnels : pas de
      // fermeture sur un état obsolète).
      setForm((f) => {
        initialSnapshot.current = {
          form: { ...f, currentPassword: '', newPassword: '', confirmPassword: '' },
          avatarValue: { url: user.avatarUrl || null },
        }
        return { ...f, currentPassword: '', newPassword: '', confirmPassword: '' }
      })
      // Après sauvegarde : le champ « Mot de passe actuel » est vidé (état + DOM).
      clearCurrentPassword()
      flash(hadAvatarFile ? t('profile.toastUpdatedAvatar') : t('profile.toastUpdated'))
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const previewUrl = avatarFile ? avatarFile.url : avatar ? avatar.url : null

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-10 text-slate-400">
        {t('profile.loading')}
      </div>
    )
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-8 space-y-6">
      <header>
        {/* Nomenclature officielle (i18n profile.title / navbar.myProfile) : « Mon profil ».
            Lettrage COMICS US (Bangers, majuscules, blanc + liseré/ombre noire —
            .comic-page-title dans index.css), harmonisé aux titres principaux
            « MES DISQUES » / « MES BD » — identique sous tous les thèmes. */}
        <h1 className="cb-page-title comic-page-title text-2xl font-extrabold">{t('profile.title')}</h1>
      </header>

      {toast && (
        <p className="text-sm text-amber-800 bg-amber-100 border border-amber-500/30 rounded-lg px-3 py-2">
          {toast}
        </p>
      )}

      <form onSubmit={submit} className="card p-6 space-y-4">
        {error && <p className="text-sm text-rose-600">{error}</p>}

        {/* --- Image de profil --- */}
        <h2 className="font-bold text-white">{t('profile.avatarSection')}</h2>
        <div className="flex items-center gap-4">
          <Avatar
            user={{ firstName: form.firstName, lastName: form.lastName, avatarUrl: previewUrl }}
            size={72}
            onImageError={() => setAvatarError(t('profile.imageLoadError'))}
          />
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn-ghost !py-1.5 !px-3"
                onClick={() => fileInput.current && fileInput.current.click()}
                disabled={saving}
              >
                {previewUrl ? t('profile.changeImage') : t('profile.chooseImage')}
              </button>
              {avatarFile && !(cropOpen && cropOpen.url) && (
                <button
                  type="button"
                  className="btn-ghost !py-1.5 !px-3"
                  onClick={() => {
                    // object URL dédiée à la fenêtre : l'URL de la preview
                    // n'est jamais révoquée à l'annulation.
                    setCropOpen({ url: URL.createObjectURL(avatarFile.file), file: avatarFile.file })
                  }}
                  disabled={saving}
                >
                  {t('profile.adjustCrop')}
                </button>
              )}
              {!avatarFile && avatar && avatar.url && !(cropOpen && cropOpen.url) && (
                <button
                  type="button"
                  className="btn-ghost !py-1.5 !px-3"
                  onClick={openExistingCrop}
                  disabled={saving}
                >
                  {t('profile.adjustCrop')}
                </button>
              )}
              {(previewUrl || avatarRemoving) && (
                <button
                  type="button"
                  className="btn-danger !py-1.5 !px-3"
                  onClick={removeAvatarFile}
                  disabled={saving}
                >
                  {avatarFile
                    ? t('profile.cancelNewFile')
                    : avatarRemoving
                      ? t('profile.cancelRemoval')
                      : t('profile.removeImage')}
                </button>
              )}
            </div>
            {avatarFile && (
              <p className="text-[11px] text-amber-700">{t('profile.newAvatarAdjusted')}</p>
            )}
            {avatarRemoving && !avatarFile && (
              <p className="text-[11px] text-rose-600">{t('profile.imageWillBeRemoved')}</p>
            )}
            <p className="text-[11px] text-slate-500">
              {t('profile.acceptedFormats', { max: AVATAR_MAX_MB })}
            </p>
            {avatarError && <p className="text-[11px] text-rose-600">{avatarError}</p>}
            <input
              ref={fileInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              className="hidden"
              onChange={onAvatarFile}
            />
          </div>
        </div>

        <h2 className="font-bold text-white pt-2">{t('profile.personalInfo')}</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={t('profile.lastName')}>
            <input className="input" value={form.lastName} onChange={set('lastName')} required minLength={2} />
          </Field>
          <Field label={t('profile.firstName')}>
            <input className="input" value={form.firstName} onChange={set('firstName')} required minLength={2} />
          </Field>
          <Field label={t('profile.email')}>
            <input className="input" type="email" value={form.email} onChange={set('email')} required />
          </Field>
          <Field label={t('profile.login')}>
            <input className="input" value={form.login} onChange={set('login')} required minLength={2} />
          </Field>
          <Field label={t('profile.phone')}>
            <input className="input" value={form.phone} onChange={set('phone')} placeholder={t('profile.phonePlaceholder')} />
          </Field>
          <Field label={t('profile.gender')}>
            <select className="input" value={form.gender} onChange={set('gender')}>
              <option value="">{t('profile.genderChoose')}</option>
              {GENDERS.map((g) => (
                <option key={g} value={g}>
                  {g === 'O' ? t('profile.genderOther') : g}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('profile.birthDate')}>
            <input className="input" type="date" value={form.birthDate} onChange={set('birthDate')} />
          </Field>
          <Field label={t('profile.country')}>
            <input className="input" value={form.country} onChange={set('country')} placeholder={t('profile.countryPlaceholder')} />
          </Field>
        </div>
        <Field label={t('profile.address')}>
          <input className="input" value={form.address} onChange={set('address')} placeholder={t('profile.addressPlaceholder')} />
        </Field>
        <Field label={t('profile.bio')}>
          <textarea
            className="input min-h-[90px]"
            value={form.bio}
            onChange={set('bio')}
            maxLength={500}
            placeholder={t('profile.bioPlaceholder')}
          />
        </Field>

        {/* Le choix du THEME a été centralisé dans le menu déroulant de
            l'avatar (Navbar.jsx) — cette page ne le gère plus. */}

        <h2 className="font-bold text-white pt-2">{t('profile.password')}</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label={t('profile.currentPassword')}>
            <PasswordInput
              inputRef={currentPasswordInput}
              value={form.currentPassword}
              onChange={set('currentPassword')}
              autoComplete="off"
              placeholder={t('profile.currentPasswordPlaceholder')}
            />
          </Field>
          <div />
          <Field label={t('profile.newPassword')}>
            <PasswordInput
              value={form.newPassword}
              onChange={set('newPassword')}
              minLength="8"
              autoComplete="new-password"
              placeholder={t('profile.minChars')}
            />
          </Field>
          <Field label={t('profile.confirmPassword')}>
            <PasswordInput
              value={form.confirmPassword}
              onChange={set('confirmPassword')}
              minLength="8"
              autoComplete="new-password"
              placeholder={t('profile.confirmPasswordPlaceholder')}
            />
          </Field>
        </div>

        {/* --- 2FA (Google Authenticator / TOTP) — optionnelle --- */}
        <h2 className="font-bold text-white pt-2">{t('profile.totpTitle')}</h2>

        {totpError && (
          <p className="text-sm text-rose-600 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
            {totpError}
          </p>
        )}

        {!totpEnabled && !totpSetup && (
          <div className="flex items-center justify-between gap-3">
            <span className="badge bg-night-700 text-slate-400">{t('profile.totpInactive')}</span>
            <button type="button" className="btn-primary" onClick={startTotpSetup} disabled={totpBusy || saving}>
              {t('profile.totpActivate')}
            </button>
          </div>
        )}

        {!totpEnabled && totpSetup && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              {/* QR code (data URL) — à scanner avec Google Authenticator. */}
              {totpSetup.qr ? (
                <img
                  src={totpSetup.qr}
                  alt={t('profile.totpQrAlt')}
                  className="w-[180px] h-[180px] rounded-lg bg-white p-2"
                />
              ) : (
                <div className="w-[180px] h-[180px] rounded-lg bg-night-800 grid place-items-center text-xs text-slate-500">
                  {t('profile.totpQrLoading')}
                </div>
              )}
              <div className="flex-1 space-y-3">
                <p className="text-xs text-slate-400">{t('profile.totpScanHint')}</p>
                {/* Clé secrète en clair (saisie manuelle possible). */}
                <div>
                  <span className="label">{t('profile.totpSecret')}</span>
                  <code className="block mt-1 text-[13px] font-mono break-all text-gold-300 bg-night-800/60 border border-night-600/50 rounded-lg px-3 py-2">
                    {totpSetup.secret}
                  </code>
                </div>
                <div>
                  <label className="label">{t('profile.totpCode')}</label>
                  <input
                    className="input text-center tracking-[0.4em] font-mono text-lg"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000000"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                  />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" onClick={enableTotp} disabled={totpBusy || saving || totpCode.length !== 6}>
                {t('profile.totpConfirmEnable')}
              </button>
              <button type="button" className="btn-ghost" onClick={() => { setTotpSetup(null); setTotpCode(''); setTotpError('') }} disabled={totpBusy || saving}>
                {t('common.cancel')}
              </button>
            </div>
          </div>
        )}

        {totpEnabled && (
          <div className="flex items-center justify-between gap-3">
            <span className="badge bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">{t('profile.totpActive')}</span>
            <button type="button" className="btn-danger" onClick={disableTotp} disabled={totpBusy || saving}>
              {t('profile.totpDeactivate')}
            </button>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className="btn-ghost" onClick={resetForm} disabled={saving}>{t('common.cancel')}</button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </div>

        {/* Fenêtre d'ajustement / recentrage manuel avant validation */}
        {cropOpen && cropOpen.url && (
          <AvatarCropModal
            file={cropOpen.file}
            url={cropOpen.url}
            existingUrl={cropOpen.existingUrl}
            existingName={cropOpen.existingName || ''}
            label={t('profile.cropLabel')}
            onClose={cancelCrop}
            onAdjust={onAdjustAvatar}
            disabled={saving}
          />
        )}
      </form>
    </div>
  )
}

function Field({ label, children }) {
  return (
    <div>
      <label className="label">{label}</label>
      {children}
    </div>
  )
}
