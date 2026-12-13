/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

//! What a delete in the file manager did, said in a notification. Shared by the Linux
//! Files drive and the Windows File Explorer folder: both delete into the Proton trash
//! where the file manager says "permanently", so the app says what really happened.
#![cfg_attr(target_os = "macos", allow(dead_code))]

#[cfg(windows)]
use std::collections::HashMap;
#[cfg(windows)]
use std::sync::{Mutex, OnceLock};

/// What a delete in the file manager actually did to the library. The file manager itself
/// says it deletes "permanently", which is never true here, so the app says what was.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub(crate) enum Notice {
    Trashed,
    LeftAlbum(String),
    Unfavorited,
    AlbumDeleted(String),
    /// Dragged out of `Trash/` back onto the timeline or into an album.
    Restored,
    /// A delete in `Trash/`, refused: it stays in the Proton trash. Linux only: on
    /// Windows, Explorer reports the refusal itself.
    #[cfg_attr(windows, allow(dead_code))]
    TrashKept,
    /// Something dropped into `Shared/` or `Trash/`, which take nothing. Linux only, as
    /// `TrashKept` is.
    #[cfg_attr(windows, allow(dead_code))]
    ReadOnly,
    /// A file put in that is not a photo or video, so nothing was uploaded for it. Its
    /// line depends on the count, so it is worded by `notice_lines`, not `notice_text`.
    NotMedia,
    /// A photo saved over in the file manager, which took the photo's place in the library.
    Replaced,
    /// A photo saved over that went up as a new photo beside the original, which could not be replaced.
    EditCopied,
    /// A photo saved over whose edit did not go up: the file stays, the photo is unchanged. Windows only.
    #[cfg_attr(not(windows), allow(dead_code))]
    EditNotTaken,
    /// A photo saved over whose original another device replaced meanwhile: the edit went up beside it. Linux only.
    #[cfg_attr(windows, allow(dead_code))]
    EditConflict,
    /// A photo saved over whose edit still did not go up after every try: the file stays. Windows only.
    #[cfg_attr(not(windows), allow(dead_code))]
    EditGaveUp,
}

/// The notice's title and text, in the app's language: `{n}` is how many photos, `{album}`
/// the album's name.
pub(crate) fn notice_text(lang: &str, notice: &Notice) -> (&'static str, &'static str) {
    let i = match notice {
        Notice::Trashed => 0,
        Notice::LeftAlbum(_) => 1,
        Notice::Unfavorited => 2,
        Notice::AlbumDeleted(_) => 3,
        Notice::Restored => 4,
        Notice::TrashKept => 5,
        Notice::ReadOnly => 6,
        Notice::Replaced => 7,
        Notice::EditCopied => 8,
        Notice::EditNotTaken => 9,
        Notice::EditConflict => 10,
        Notice::EditGaveUp => 11,
        Notice::NotMedia => return ("", ""),
    };
    let table: [(&str, &str); 12] = match lang {
        "hu" => [
            ("A Proton kukájába került ({n})", "Ha tévedés volt, visszaállíthatod a Trash mappából."),
            ("Kikerült a(z) „{album}” albumból ({n})", "Csak az albumból: a fotók a Photos mappában megvannak."),
            ("Kikerült a kedvencek közül ({n})", "A fotók a Photos mappában megvannak."),
            ("A(z) „{album}” album törölve", "A fotói a Photos mappában megvannak."),
            ("Visszaállítva a kukából ({n})", "A fotók újra a Photos mappában vannak."),
            ("A Proton kukájában maradt ({n})", "A Trash mappából a Fájlokban semmi nem törlődik. Visszaállításhoz húzd a Photos mappába, a kukát az appban ürítheted."),
            ("Ide nem lehet feltölteni ({n})", "A Shared és a Trash mappa csak olvasható. A fotókat a Photos mappába vagy egy albummappába húzd."),
            ("Lecserélve a szerkesztett változatra ({n})", "Az eredeti a Proton kukájában van."),
            ("A szerkesztés másolatként mentve ({n})", "Az eredetit nem lehetett lecserélni, így mindkettő megvan."),
            ("A szerkesztés nem lett feltöltve ({n})", "A módosított fájl a mappában marad, a Protonban lévő fotó nem változott."),
            ("A szerkesztés új fotóként mentve ({n})", "A fotót közben egy másik eszközön módosították, ezért a szerkesztésed mellette megmaradt."),
            ("A szerkesztés végleg nem lett feltöltve ({n})", "Többszöri próba után sem sikerült. A módosított fájl a mappában marad; mentsd újra, ha még kell."),
        ],
        "de" => [
            ("In den Proton-Papierkorb verschoben ({n})", "Falls das ein Versehen war: aus Trash wiederherstellen."),
            ("Aus „{album}“ entfernt ({n})", "Nur aus dem Album: die Fotos sind weiterhin in Photos."),
            ("Aus den Favoriten entfernt ({n})", "Die Fotos sind weiterhin in Photos."),
            ("Album „{album}“ gelöscht", "Seine Fotos sind weiterhin in Photos."),
            ("Aus dem Papierkorb wiederhergestellt ({n})", "Die Fotos sind wieder in Photos."),
            ("Im Proton-Papierkorb behalten ({n})", "Aus Trash wird in Dateien nichts gelöscht. Zum Wiederherstellen nach Photos ziehen; geleert wird der Papierkorb in der App."),
            ("Hier kann nichts hinzugefügt werden ({n})", "Shared und Trash sind schreibgeschützt. Fotos nach Photos oder in einen Albumordner ziehen."),
            ("Durch deine Bearbeitung ersetzt ({n})", "Das Original liegt im Proton-Papierkorb."),
            ("Bearbeitung als Kopie gespeichert ({n})", "Das Original ließ sich nicht ersetzen, daher sind beide vorhanden."),
            ("Bearbeitung nicht hochgeladen ({n})", "Die geänderte Datei bleibt im Ordner, das Foto in Proton ist unverändert."),
            ("Bearbeitung als neues Foto gespeichert ({n})", "Das Foto wurde inzwischen auf einem anderen Gerät geändert, deine Bearbeitung bleibt daneben erhalten."),
            ("Bearbeitung endgültig nicht hochgeladen ({n})", "Auch nach mehreren Versuchen nicht. Die geänderte Datei bleibt im Ordner; speichere sie erneut, falls nötig."),
        ],
        "es" => [
            ("Movido a la papelera de Proton ({n})", "Si fue un error, restáuralo desde Trash."),
            ("Quitado de «{album}» ({n})", "Solo del álbum: las fotos siguen en Photos."),
            ("Quitado de Favoritos ({n})", "Las fotos siguen en Photos."),
            ("Álbum «{album}» eliminado", "Sus fotos siguen en Photos."),
            ("Restaurado de la papelera ({n})", "Las fotos vuelven a estar en Photos."),
            ("Se queda en la papelera de Proton ({n})", "Desde Archivos no se elimina nada de Trash. Para restaurar, arrastra a Photos; la papelera se vacía en la app."),
            ("Aquí no se puede añadir nada ({n})", "Shared y Trash son de solo lectura. Suelta las fotos en Photos o en la carpeta de un álbum."),
            ("Sustituido por tu edición ({n})", "El original está en la papelera de Proton."),
            ("Tu edición se guardó como copia ({n})", "No se pudo sustituir el original, así que están los dos."),
            ("Edición no subida ({n})", "El archivo modificado se queda en la carpeta; la foto en Proton no cambia."),
            ("Edición guardada como foto nueva ({n})", "La foto se cambió mientras tanto en otro dispositivo, así que tu edición se conserva a su lado."),
            ("La edición no se subió ({n})", "Tras varios intentos no fue posible. El archivo modificado sigue en la carpeta; guárdalo de nuevo si lo necesitas."),
        ],
        "fr" => [
            ("Placé dans la corbeille Proton ({n})", "En cas d'erreur, restaurez depuis Trash."),
            ("Retiré de « {album} » ({n})", "Seulement de l'album : les photos restent dans Photos."),
            ("Retiré des favoris ({n})", "Les photos restent dans Photos."),
            ("Album « {album} » supprimé", "Ses photos restent dans Photos."),
            ("Restauré depuis la corbeille ({n})", "Les photos sont de retour dans Photos."),
            ("Conservé dans la corbeille Proton ({n})", "Rien n'est supprimé de Trash depuis Fichiers. Pour restaurer, faites glisser vers Photos ; la corbeille se vide dans l'app."),
            ("Rien ne peut être ajouté ici ({n})", "Shared et Trash sont en lecture seule. Déposez les photos dans Photos ou dans le dossier d'un album."),
            ("Remplacé par votre modification ({n})", "L'original est dans la corbeille Proton."),
            ("Modification enregistrée comme copie ({n})", "L'original n'a pas pu être remplacé : les deux sont conservés."),
            ("Modification non envoyée ({n})", "Le fichier modifié reste dans le dossier ; la photo dans Proton est inchangée."),
            ("Modification enregistrée comme nouvelle photo ({n})", "La photo a été changée entre-temps sur un autre appareil, ta modification est donc gardée à côté."),
            ("Modification non envoyée ({n})", "Aucun des essais n’a réussi. Le fichier modifié reste dans le dossier ; enregistre-le à nouveau si besoin."),
        ],
        "it" => [
            ("Spostato nel cestino di Proton ({n})", "Se è stato un errore, ripristina da Trash."),
            ("Rimosso da «{album}» ({n})", "Solo dall'album: le foto sono ancora in Photos."),
            ("Rimosso dai preferiti ({n})", "Le foto sono ancora in Photos."),
            ("Album «{album}» eliminato", "Le sue foto sono ancora in Photos."),
            ("Ripristinato dal cestino ({n})", "Le foto sono di nuovo in Photos."),
            ("Rimasto nel cestino di Proton ({n})", "Da File non si elimina nulla da Trash. Per ripristinare trascina in Photos; il cestino si svuota nell'app."),
            ("Qui non si può aggiungere nulla ({n})", "Shared e Trash sono di sola lettura. Trascina le foto in Photos o nella cartella di un album."),
            ("Sostituito con la tua modifica ({n})", "L'originale è nel cestino di Proton."),
            ("Modifica salvata come copia ({n})", "Non è stato possibile sostituire l'originale, quindi ci sono entrambi."),
            ("Modifica non caricata ({n})", "Il file modificato resta nella cartella; la foto in Proton non cambia."),
            ("Modifica salvata come nuova foto ({n})", "Nel frattempo la foto è stata cambiata su un altro dispositivo, quindi la tua modifica resta accanto."),
            ("Modifica non caricata ({n})", "Nessun tentativo è riuscito. Il file modificato resta nella cartella; salvalo di nuovo se serve."),
        ],
        "nl" => [
            ("Naar de Proton-prullenbak verplaatst ({n})", "Was dat een vergissing? Herstel vanuit Trash."),
            ("Uit ‘{album}’ gehaald ({n})", "Alleen uit het album: de foto's staan nog in Photos."),
            ("Uit favorieten gehaald ({n})", "De foto's staan nog in Photos."),
            ("Album ‘{album}’ verwijderd", "De foto's staan nog in Photos."),
            ("Hersteld uit de prullenbak ({n})", "De foto's staan weer in Photos."),
            ("In de Proton-prullenbak gebleven ({n})", "Uit Trash wordt in Bestanden niets verwijderd. Sleep naar Photos om te herstellen; legen doe je in de app."),
            ("Hier kan niets worden toegevoegd ({n})", "Shared en Trash zijn alleen-lezen. Zet foto's in Photos of in een albummap."),
            ("Vervangen door je bewerking ({n})", "Het origineel staat in de Proton-prullenbak."),
            ("Bewerking als kopie opgeslagen ({n})", "Het origineel kon niet worden vervangen, dus beide staan er."),
            ("Bewerking niet geüpload ({n})", "Het gewijzigde bestand blijft in de map; de foto in Proton is ongewijzigd."),
            ("Bewerking opgeslagen als nieuwe foto ({n})", "De foto is intussen op een ander apparaat gewijzigd, dus je bewerking blijft ernaast bewaard."),
            ("Bewerking definitief niet geüpload ({n})", "Ook na meerdere pogingen niet. Het gewijzigde bestand blijft in de map; sla het opnieuw op als het nog nodig is."),
        ],
        "pl" => [
            ("Przeniesiono do kosza Proton ({n})", "Jeśli to pomyłka, przywróć z Trash."),
            ("Usunięto z albumu „{album}” ({n})", "Tylko z albumu: zdjęcia nadal są w Photos."),
            ("Usunięto z ulubionych ({n})", "Zdjęcia nadal są w Photos."),
            ("Usunięto album „{album}”", "Jego zdjęcia nadal są w Photos."),
            ("Przywrócono z kosza ({n})", "Zdjęcia znów są w Photos."),
            ("Pozostało w koszu Proton ({n})", "W Plikach nic nie jest usuwane z Trash. Aby przywrócić, przeciągnij do Photos; kosz opróżnisz w aplikacji."),
            ("Tu nie można nic dodać ({n})", "Shared i Trash są tylko do odczytu. Upuść zdjęcia w Photos lub w folderze albumu."),
            ("Zastąpiono Twoją edycją ({n})", "Oryginał jest w koszu Proton."),
            ("Edycję zapisano jako kopię ({n})", "Nie udało się zastąpić oryginału, więc są oba."),
            ("Nie przesłano edycji ({n})", "Zmieniony plik zostaje w folderze, a zdjęcie w Proton się nie zmienia."),
            ("Edycja zapisana jako nowe zdjęcie ({n})", "Zdjęcie zostało w międzyczasie zmienione na innym urządzeniu, więc twoja edycja jest zachowana obok."),
            ("Edycja ostatecznie nie została przesłana ({n})", "Kilka prób się nie udało. Zmieniony plik zostaje w folderze; zapisz go ponownie, jeśli jest potrzebny."),
        ],
        "cs" => [
            ("Přesunuto do koše Proton ({n})", "Pokud to byla chyba, obnovte je z Trash."),
            ("Odebráno z alba „{album}“ ({n})", "Jen z alba: fotky jsou dál v Photos."),
            ("Odebráno z oblíbených ({n})", "Fotky jsou dál v Photos."),
            ("Album „{album}“ smazáno", "Jeho fotky jsou dál v Photos."),
            ("Obnoveno z koše ({n})", "Fotky jsou zpět v Photos."),
            ("Zůstalo v koši Proton ({n})", "Ze složky Trash se v Souborech nic nemaže. Pro obnovení přetáhněte do Photos; koš vyprázdníte v aplikaci."),
            ("Sem nelze nic přidat ({n})", "Shared a Trash jsou jen pro čtení. Fotky přetáhněte do Photos nebo do složky alba."),
            ("Nahrazeno vaší úpravou ({n})", "Originál je v koši Proton."),
            ("Úprava uložena jako kopie ({n})", "Originál nešlo nahradit, takže zůstávají oba."),
            ("Úprava nenahrána ({n})", "Změněný soubor zůstává ve složce a fotka v Protonu je beze změny."),
            ("Úprava uložena jako nová fotka ({n})", "Fotka byla mezitím změněna na jiném zařízení, takže tvoje úprava zůstala vedle ní."),
            ("Úprava nakonec nebyla nahrána ({n})", "Ani po několika pokusech to nešlo. Změněný soubor zůstává ve složce; ulož ho znovu, pokud je potřeba."),
        ],
        "sk" => [
            ("Presunuté do koša Proton ({n})", "Ak to bola chyba, obnovte ich z Trash."),
            ("Odobraté z albumu „{album}“ ({n})", "Len z albumu: fotky sú ďalej v Photos."),
            ("Odobraté z obľúbených ({n})", "Fotky sú ďalej v Photos."),
            ("Album „{album}“ vymazaný", "Jeho fotky sú ďalej v Photos."),
            ("Obnovené z koša ({n})", "Fotky sú späť v Photos."),
            ("Zostalo v koši Proton ({n})", "Z priečinka Trash sa v Súboroch nič nemaže. Na obnovenie potiahnite do Photos; kôš vyprázdnite v aplikácii."),
            ("Sem nemožno nič pridať ({n})", "Shared a Trash sú len na čítanie. Fotky potiahnite do Photos alebo do priečinka albumu."),
            ("Nahradené vašou úpravou ({n})", "Originál je v koši Proton."),
            ("Úprava uložená ako kópia ({n})", "Originál sa nedal nahradiť, takže zostávajú oba."),
            ("Úprava nenahraná ({n})", "Zmenený súbor zostáva v priečinku a fotka v Protone je bez zmeny."),
            ("Úprava uložená ako nová fotka ({n})", "Fotka sa medzitým zmenila na inom zariadení, preto tvoja úprava zostala vedľa nej."),
            ("Úprava napokon nebola nahraná ({n})", "Ani po niekoľkých pokusoch to nešlo. Zmenený súbor zostáva v priečinku; ulož ho znova, ak je potrebný."),
        ],
        "sl" => [
            ("Premaknjeno v Protonov koš ({n})", "Če je bila pomota, jih obnovite iz Trash."),
            ("Odstranjeno iz albuma »{album}« ({n})", "Samo iz albuma: fotografije so še vedno v Photos."),
            ("Odstranjeno iz priljubljenih ({n})", "Fotografije so še vedno v Photos."),
            ("Album »{album}« izbrisan", "Njegove fotografije so še vedno v Photos."),
            ("Obnovljeno iz koša ({n})", "Fotografije so spet v Photos."),
            ("Ostalo v Protonovem košu ({n})", "Iz mape Trash se v Datotekah nič ne izbriše. Za obnovitev povlecite v Photos; koš izpraznite v aplikaciji."),
            ("Sem ni mogoče ničesar dodati ({n})", "Shared in Trash sta samo za branje. Fotografije spustite v Photos ali v mapo albuma."),
            ("Zamenjano z vašim urejanjem ({n})", "Izvirnik je v Protonovem košu."),
            ("Urejanje shranjeno kot kopija ({n})", "Izvirnika ni bilo mogoče zamenjati, zato sta tu oba."),
            ("Urejanje ni naloženo ({n})", "Spremenjena datoteka ostane v mapi, fotografija v Protonu je nespremenjena."),
            ("Urejanje shranjeno kot nova fotografija ({n})", "Fotografija je bila medtem spremenjena v drugi napravi, zato je tvoje urejanje ohranjeno ob njej."),
            ("Urejanje dokončno ni bilo naloženo ({n})", "Tudi po več poskusih ni uspelo. Spremenjena datoteka ostane v mapi; po potrebi jo shrani znova."),
        ],
        _ => [
            ("Moved to the Proton trash ({n})", "If that was a mistake, restore from Trash."),
            ("Removed from “{album}” ({n})", "Only from the album: the photos are still in Photos."),
            ("Removed from Favorites ({n})", "The photos are still in Photos."),
            ("Album “{album}” deleted", "Its photos are still in Photos."),
            ("Restored from the trash ({n})", "The photos are back in Photos."),
            ("Kept in the Proton trash ({n})", "Nothing is deleted from Trash in Files. To restore, drag into Photos; empty the trash in the app."),
            ("Nothing can be added here ({n})", "Shared and Trash are read-only. Drop photos into Photos or an album's folder."),
            ("Replaced with your edit ({n})", "The original is in the Proton trash."),
            ("Your edit is saved as a copy ({n})", "The original could not be replaced, so both are in the library."),
            ("Edit not uploaded ({n})", "The changed file stays in the folder and the photo in Proton is unchanged."),
            ("Saved as a new photo ({n})", "The photo was changed on another device meanwhile, so your edit is kept beside it."),
            ("Edit not uploaded after several tries ({n})", "The changed file stays in the folder. Save it again if you still want it uploaded."),
        ],
    };
    table[i]
}

/// The notice's title and text with the count and the album filled in, in the app's language.
pub(crate) fn notice_lines(lang: &str, notice: &Notice, count: usize) -> (String, String) {
    if *notice == Notice::NotMedia {
        return (not_media_line(lang, count), String::new());
    }
    let (title, body) = notice_text(lang, notice);
    let album = match notice {
        Notice::LeftAlbum(a) | Notice::AlbumDeleted(a) => a.as_str(),
        _ => "",
    };
    let fill = |s: &str| s.replace("{n}", &count.to_string()).replace("{album}", album);
    (fill(title), fill(body))
}

/// "{n} files skipped: not a photo or video", word for word as the window and the phone say it,
/// in the plural form the count takes in `lang`.
pub(crate) fn not_media_line(lang: &str, n: usize) -> String {
    let (one, two, few, many, other) = match lang {
        "hu" => ("{n} fájl kihagyva: nem fotó vagy videó", "{n} fájl kihagyva: nem fotó vagy videó", "{n} fájl kihagyva: nem fotó vagy videó", "{n} fájl kihagyva: nem fotó vagy videó", "{n} fájl kihagyva: nem fotó vagy videó"),
        "de" => ("{n} Datei übersprungen: kein Foto oder Video", "{n} Dateien übersprungen: kein Foto oder Video", "{n} Dateien übersprungen: kein Foto oder Video", "{n} Dateien übersprungen: kein Foto oder Video", "{n} Dateien übersprungen: kein Foto oder Video"),
        "es" => ("{n} archivo omitido: no es una foto ni un vídeo", "{n} archivos omitidos: no son fotos ni vídeos", "{n} archivos omitidos: no son fotos ni vídeos", "{n} archivos omitidos: no son fotos ni vídeos", "{n} archivos omitidos: no son fotos ni vídeos"),
        "fr" => ("{n} fichier ignoré : ce n’est pas une photo ou une vidéo", "{n} fichiers ignorés : ce ne sont pas des photos ou des vidéos", "{n} fichiers ignorés : ce ne sont pas des photos ou des vidéos", "{n} fichiers ignorés : ce ne sont pas des photos ou des vidéos", "{n} fichiers ignorés : ce ne sont pas des photos ou des vidéos"),
        "it" => ("{n} file saltato: non è una foto o un video", "{n} file saltati: non sono foto o video", "{n} file saltati: non sono foto o video", "{n} file saltati: non sono foto o video", "{n} file saltati: non sono foto o video"),
        "nl" => ("{n} bestand overgeslagen: geen foto of video", "{n} bestanden overgeslagen: geen foto of video", "{n} bestanden overgeslagen: geen foto of video", "{n} bestanden overgeslagen: geen foto of video", "{n} bestanden overgeslagen: geen foto of video"),
        "pl" => ("Pominięto {n} plik: to nie zdjęcie ani film", "Pominięto {n} pliku: to nie zdjęcia ani filmy", "Pominięto {n} pliki: to nie zdjęcia ani filmy", "Pominięto {n} plików: to nie zdjęcia ani filmy", "Pominięto {n} pliku: to nie zdjęcia ani filmy"),
        "cs" => ("{n} soubor přeskočen: není to fotka ani video", "{n} souborů přeskočeno: nejsou to fotky ani videa", "{n} soubory přeskočeny: nejsou to fotky ani videa", "{n} souboru přeskočeno: nejsou to fotky ani videa", "{n} souborů přeskočeno: nejsou to fotky ani videa"),
        "sk" => ("{n} súbor vynechaný: nie je to fotka ani video", "{n} súborov vynechaných: nie sú to fotky ani videá", "{n} súbory vynechané: nie sú to fotky ani videá", "{n} súboru vynechaného: nie sú to fotky ani videá", "{n} súborov vynechaných: nie sú to fotky ani videá"),
        "sl" => ("{n} datoteka preskočena: ni fotografija ali video", "{n} datoteki preskočeni: nista fotografiji ali videa", "{n} datoteke preskočene: niso fotografije ali videi", "{n} datotek preskočenih: niso fotografije ali videi", "{n} datotek preskočenih: niso fotografije ali videi"),
        _ => ("{n} file skipped: not a photo or video", "{n} files skipped: not a photo or video", "{n} files skipped: not a photo or video", "{n} files skipped: not a photo or video", "{n} files skipped: not a photo or video"),
    };
    let form = match (lang, n) {
        (_, 1) => one,
        ("sl", _) if n % 100 == 1 => one,
        ("sl", _) if n % 100 == 2 => two,
        ("sl", _) if matches!(n % 100, 3 | 4) => few,
        ("cs" | "sk", 2..=4) => few,
        ("pl", _) if matches!(n % 10, 2..=4) && !matches!(n % 100, 12..=14) => few,
        ("pl", _) => many,
        _ => other,
    };
    form.replace("{n}", &n.to_string())
}

/// The app's language on Windows: the one chosen in its settings, else the language
/// Windows shows itself in, which is what the window picks too.
#[cfg(windows)]
fn app_language(app: &tauri::AppHandle) -> String {
    if let Some(lang) = crate::page_setting(app, "lang").and_then(|v| v.as_str().map(str::to_string)) {
        return lang.chars().take(2).collect::<String>().to_lowercase();
    }
    // The primary language of the user's display language, as a LANGID.
    let primary = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() } & 0x3ff;
    match primary {
        0x05 => "cs",
        0x07 => "de",
        0x0a => "es",
        0x0c => "fr",
        0x0e => "hu",
        0x10 => "it",
        0x13 => "nl",
        0x15 => "pl",
        0x1b => "sk",
        0x24 => "sl",
        _ => "en",
    }
    .to_string()
}

#[cfg(windows)]
fn pending() -> &'static Mutex<HashMap<Notice, usize>> {
    static PENDING: OnceLock<Mutex<HashMap<Notice, usize>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Count one photo into a notice, shown a moment later together with every other one the
/// same action touched, so deleting fifty is one notice rather than fifty.
#[cfg(windows)]
pub(crate) fn tell(app: &tauri::AppHandle, notice: Notice) {
    let first = {
        let mut pending = pending().lock().unwrap();
        let count = pending.entry(notice.clone()).or_insert(0);
        *count += 1;
        *count == 1
    };
    if !first {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let count = pending().lock().unwrap().remove(&notice).unwrap_or(1);
        let (title, body) = notice_lines(&app_language(&app), &notice, count);
        if let Err(e) = toast(&title, &body) {
            crate::note(&app, &format!("[explorer] notification not shown: {e}"));
        }
    });
}

/// The id Windows files the app's notifications under: the installer's own, so they
/// group with the app in the notification centre.
#[cfg(windows)]
const AUMID: &str = "eu.akoos.photos.desktop";

/// A notification in the Windows notification centre. An app that is not packaged has
/// to name itself to Windows first, by its id, a display name and an icon.
#[cfg(windows)]
fn toast(title: &str, body: &str) -> windows::core::Result<()> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    register_app();
    let xml = format!(
        "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
        xml_escape(title),
        xml_escape(body)
    );
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(AUMID))?.Show(&toast)
}

/// Names the app to Windows for its notifications, once per run: per user, under
/// `HKCU\Software\Classes\AppUserModelId`, with the icon written beside the app's data.
#[cfg(windows)]
fn register_app() {
    static DONE: std::sync::Once = std::sync::Once::new();
    DONE.call_once(|| {
        let icon = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .map(|d| d.join(AUMID).join("notification.png"));
        if let Some(icon) = &icon {
            let _ = std::fs::write(icon, include_bytes!("../icons/128x128.png"));
        }
        let Ok((key, _)) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .create_subkey(format!("Software\\Classes\\AppUserModelId\\{AUMID}"))
        else {
            return;
        };
        let _ = key.set_value("DisplayName", &"Photos for Proton");
        if let Some(icon) = icon {
            let _ = key.set_value("IconUri", &icon.to_string_lossy().into_owned());
        }
    });
}

#[cfg(windows)]
fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Shows a real notification, to look at: `cargo test -- --ignored shows_a_notification`.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn shows_a_notification() {
        toast("Moved to the Proton trash (2)", "If that was a mistake, restore from Trash.").unwrap();
    }

    #[test]
    fn every_language_says_what_a_delete_did() {
        let notices = [
            Notice::Trashed,
            Notice::LeftAlbum("a".into()),
            Notice::Unfavorited,
            Notice::AlbumDeleted("a".into()),
            Notice::Restored,
            Notice::TrashKept,
            Notice::ReadOnly,
            Notice::Replaced,
            Notice::EditCopied,
            Notice::EditNotTaken,
            Notice::EditConflict,
            Notice::EditGaveUp,
        ];
        for lang in ["en", "hu", "de", "es", "fr", "it", "nl", "pl", "cs", "sk", "sl", "xx"] {
            for notice in &notices {
                let (title, body) = notice_text(lang, notice);
                assert!(!title.is_empty() && !body.is_empty(), "{lang} {notice:?}");
                let counted = !matches!(notice, Notice::AlbumDeleted(_));
                assert_eq!(title.contains("{n}"), counted, "{lang} {notice:?}");
                let named = matches!(notice, Notice::LeftAlbum(_) | Notice::AlbumDeleted(_));
                assert_eq!(title.contains("{album}"), named, "{lang} {notice:?}");
            }
        }
        // An unknown language reads English.
        assert_eq!(notice_text("xx", &Notice::Trashed), notice_text("en", &Notice::Trashed));
    }

    #[test]
    fn a_file_that_is_not_a_photo_is_counted_in_one_line() {
        assert_eq!(not_media_line("en", 1), "1 file skipped: not a photo or video");
        assert_eq!(not_media_line("en", 3), "3 files skipped: not a photo or video");
        assert_eq!(not_media_line("xx", 2), "2 files skipped: not a photo or video");
        assert_eq!(not_media_line("hu", 2), "2 fájl kihagyva: nem fotó vagy videó");
    }

    #[test]
    fn the_skipped_line_takes_each_language_s_plural_form() {
        assert_eq!(not_media_line("cs", 3), "3 soubory přeskočeny: nejsou to fotky ani videa");
        assert_eq!(not_media_line("cs", 5), "5 souborů přeskočeno: nejsou to fotky ani videa");
        assert_eq!(not_media_line("pl", 22), "Pominięto 22 pliki: to nie zdjęcia ani filmy");
        assert_eq!(not_media_line("pl", 12), "Pominięto 12 plików: to nie zdjęcia ani filmy");
        assert_eq!(not_media_line("sl", 2), "2 datoteki preskočeni: nista fotografiji ali videa");
        assert_eq!(not_media_line("sl", 101), "101 datoteka preskočena: ni fotografija ali video");
        assert_eq!(not_media_line("sk", 4), "4 súbory vynechané: nie sú to fotky ani videá");
    }

    #[test]
    fn the_skipped_notice_is_its_line_alone() {
        assert_eq!(
            notice_lines("en", &Notice::NotMedia, 2),
            ("2 files skipped: not a photo or video".to_string(), String::new())
        );
    }

    #[test]
    fn an_edit_saved_over_a_photo_says_what_became_of_it() {
        assert_eq!(
            notice_lines("en", &Notice::Replaced, 2),
            ("Replaced with your edit (2)".to_string(), "The original is in the Proton trash.".to_string())
        );
        assert_eq!(notice_lines("hu", &Notice::EditNotTaken, 1).0, "A szerkesztés nem lett feltöltve (1)");
        assert_eq!(notice_lines("en", &Notice::EditConflict, 1).0, "Saved as a new photo (1)");
        assert_eq!(notice_lines("de", &Notice::EditGaveUp, 2).0, "Bearbeitung endgültig nicht hochgeladen (2)");
    }

    #[test]
    fn a_counted_notice_fills_its_count_and_album() {
        let (title, _) = notice_lines("en", &Notice::LeftAlbum("Trip".into()), 3);
        assert_eq!(title, "Removed from “Trip” (3)");
    }
}
