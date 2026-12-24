package io.github.tszazados.webcommander;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** A telefon indulása és az app frissítése után. */
public final class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) { ReceiveService.update(context); }
}
