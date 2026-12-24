package io.github.tszazados.webcommander;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.net.Uri;

/** A telefon vágólapja a gépre. A vágólapot csak az előtérben lévő app olvashatja, ezért kell hozzá ez a láthatatlan ablak. */
public final class ClipActivity extends Activity {
    private boolean done;

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused || done) return;
        done = true;
        ClipData clip = getSystemService(ClipboardManager.class).getPrimaryClip();
        ClipData.Item item = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0);
        Uri uri = item == null ? null : item.getUri();
        String type = uri == null ? null : getContentResolver().getType(uri);
        if (type != null && type.startsWith("image/")) {
            new Thread(() -> {
                Clips.sendImage(this, uri);
                runOnUiThread(this::finish);
            }).start();
            return;
        }
        Clips.sendText(this, item == null ? null : item.coerceToText(this));
        finish();
    }
}
