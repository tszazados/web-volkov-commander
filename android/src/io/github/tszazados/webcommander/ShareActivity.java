package io.github.tszazados.webcommander;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/** A Megosztás menüből: szöveg vagy kép a gép vágólapjára. */
public final class ShareActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent intent = getIntent();
        Uri image = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        String type = intent.getType();
        if (image != null && type != null && type.startsWith("image/")) {
            new Thread(() -> {
                Clips.sendImage(this, image);
                runOnUiThread(this::finish);
            }).start();
            return;
        }
        Clips.sendText(this, intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
        finish();
    }
}
