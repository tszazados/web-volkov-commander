package io.github.tszazados.webcommander;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * A gépek vágólapjának fogadása. Gépenként egy szál várakozik a szerverre, de csak bekapcsolt képernyőnél:
 * zsebben lévő telefonon nem fogyaszt. Amit közben másoltak, bekapcsoláskor megjön.
 */
public final class ReceiveService extends Service {
    static volatile String problem = "";

    private final Object gate = new Object();
    private boolean awake, stopped;
    private long kicks; // egy esemény (hálózat, képernyő) az újrapróbálkozás szünetét is megszakítja
    private final List<Box> boxes = new ArrayList<>();

    /** Elindítja, újraindítja vagy leállítja, a beállítások szerint. */
    static void update(Context context) {
        Intent intent = new Intent(context, ReceiveService.class);
        problem = "";
        context.stopService(intent);
        if (Store.receiving(context) && !Store.computers(context).isEmpty()) context.startForegroundService(intent);
    }

    private final BroadcastReceiver screenWatcher = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            boolean on = Intent.ACTION_SCREEN_ON.equals(intent.getAction());
            List<Box> waiting;
            synchronized (gate) {
                awake = on;
                kicks++;
                gate.notifyAll();
                waiting = new ArrayList<>(boxes);
            }
            if (!on) new Thread(() -> waiting.forEach(Box::interrupt)).start();
        }
    };

    private final ConnectivityManager.NetworkCallback networkWatcher = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) {
            synchronized (gate) {
                kicks++;
                gate.notifyAll();
            }
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("receive", "Receiving the clipboard", NotificationManager.IMPORTANCE_MIN));
        Notification notification = new Notification.Builder(this, "receive")
            .setSmallIcon(R.drawable.tile).setContentTitle("Shared clipboard").setContentText("What you copy on the computer appears here")
            .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE))
            .setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, notification);

        awake = getSystemService(PowerManager.class).isInteractive();
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_SCREEN_OFF);
        registerReceiver(screenWatcher, filter);
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networkWatcher);
        for (Store.Computer computer : Store.computers(this)) {
            try {
                Box box = computer.box();
                boxes.add(box);
                new Thread(() -> receive(computer, box), "clip " + computer.name).start();
            } catch (Exception e) {
                problem = "A saved connection is damaged; connect the computer again";
            }
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) { return START_STICKY; }

    private void receive(Store.Computer computer, Box box) {
        long last = Store.last(this, computer.device);
        long pause = 0;
        for (;;) {
            synchronized (gate) {
                long seen = kicks;
                long end = System.currentTimeMillis() + pause;
                try {
                    while (!stopped && (!awake || (kicks == seen && System.currentTimeMillis() < end))) {
                        gate.wait(awake ? Math.max(1, end - System.currentTimeMillis()) : 0);
                    }
                } catch (InterruptedException e) {
                    return;
                }
                if (stopped) return;
            }
            try {
                Box.Item item = box.await(last);
                pause = 0;
                problem = "";
                if (item.number == last) continue;
                synchronized (gate) {
                    if (stopped) return;
                }
                last = item.number;
                Store.last(this, computer.device, last);
                if (item.type != null) Clips.set(this, item.type, item.data);
            } catch (Box.Refused e) {
                problem = computer.name + ": " + e.getMessage();
                pause = 300_000;
            } catch (IOException | RuntimeException e) {
                synchronized (gate) {
                    if (awake && !stopped) problem = "Can't reach the server";
                }
                pause = Math.min(Math.max(2_000, pause * 2), 300_000);
            }
        }
    }

    @Override public void onDestroy() {
        synchronized (gate) {
            stopped = true;
            gate.notifyAll();
        }
        unregisterReceiver(screenWatcher);
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkWatcher);
        List<Box> waiting = new ArrayList<>(boxes);
        new Thread(() -> waiting.forEach(Box::interrupt)).start(); // a főszálon tilos a hálózat
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
