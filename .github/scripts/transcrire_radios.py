"""Transcrit en anglais les radios d'équipe des Grands Prix de l'année (OpenF1 + Whisper).
COURSES (facultatif) : liste de session_key à traiter, séparées par des virgules.

Écrit radios/<session_key>.json : {"<url de l'enregistrement>": "texte", ...}.
Les courses les plus récentes d'abord ; chaque course est enregistrée et poussée dès qu'elle est finie,
et un budget de temps limite chaque passage (les suivants reprennent où il s'est arrêté).
"""
import json, os, subprocess, sys, time
import requests
from faster_whisper import WhisperModel

API = 'https://api.openf1.org/v1/'
SOURCE = 'https://livetiming.formula1.com/'
DEBUT = time.time()
BUDGET = float(os.environ.get('BUDGET_MIN', '300')) * 60
ANNEE = int(os.environ.get('ANNEE') or time.gmtime().tm_year)


def get(chemin):
    for essai in range(6):
        r = requests.get(API + chemin, timeout=60)
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(10 * (essai + 1))
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError('OpenF1 ne répond pas : ' + chemin)


def pousser(fichier, message):
    subprocess.run(['git', 'add', fichier], check=True)
    if subprocess.run(['git', 'diff', '--cached', '--quiet']).returncode == 0:
        return
    subprocess.run(['git', 'commit', '-q', '-m', message], check=True)
    for _ in range(5):
        if subprocess.run(['git', 'push', '-q']).returncode == 0:
            return
        subprocess.run(['git', 'pull', '-q', '--rebase'], check=True)
    raise RuntimeError('push impossible')


def main():
    maintenant = time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime())
    courses = [s for s in get(f'sessions?year={ANNEE}&session_name=Race')
               if not s.get('is_cancelled') and (s.get('date_end') or s['date_start']) < maintenant]
    courses.sort(key=lambda s: s['date_start'], reverse=True)
    seules = {int(x) for x in os.environ.get('COURSES', '').split(',') if x.strip()}
    if seules:
        courses = [s for s in courses if s['session_key'] in seules]
    os.makedirs('radios', exist_ok=True)
    modele = None
    for s in courses:
        sk = s['session_key']
        fichier = f'radios/{sk}.json'
        faits = json.load(open(fichier, encoding='utf-8')) if os.path.exists(fichier) else {}
        time.sleep(2)
        clips = get(f'team_radio?session_key={sk}')
        a_faire = [c['recording_url'] for c in clips
                   if str(c.get('recording_url', '')).startswith(SOURCE) and c['recording_url'] not in faits]
        if not a_faire:
            continue
        if modele is None:
            modele = WhisperModel('small.en', device='cpu', compute_type='int8')
        print(f'{s.get("location")} ({sk}) : {len(a_faire)} radios', flush=True)
        for url in a_faire:
            if time.time() - DEBUT > BUDGET:
                break
            try:
                audio = requests.get(url, timeout=60)
                audio.raise_for_status()
                with open('/tmp/radio.mp3', 'wb') as f:
                    f.write(audio.content)
                segments, _ = modele.transcribe('/tmp/radio.mp3', language='en', beam_size=5)
                faits[url] = ' '.join(x.text.strip() for x in segments).strip()
            except Exception as e:  # un enregistrement illisible ne bloque pas les autres
                print('échec', url, e, flush=True)
        with open(fichier, 'w', encoding='utf-8') as f:
            json.dump(faits, f, ensure_ascii=False, indent=0, sort_keys=True)
        pousser(fichier, f'Radios transcrites : {s.get("location")} {ANNEE} ({len(faits)}/{len(clips)})')
        if time.time() - DEBUT > BUDGET:
            print('Budget de temps atteint : la suite au prochain passage.')
            return


if __name__ == '__main__':
    sys.exit(main())
