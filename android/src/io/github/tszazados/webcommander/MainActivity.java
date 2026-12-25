package io.github.tszazados.webcommander;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import java.util.List;
import org.json.JSONObject;

/** A párosított gépek, a fogadás kapcsolója, és a párosítás. */
public final class MainActivity extends Activity {
    private LinearLayout page;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        int edge = size(20);
        page.setPadding(edge, edge, edge, edge);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(page);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> { // az Android 15 a rendszersávok alá is rajzol
            view.setPadding(0, insets.getSystemWindowInsetTop(), 0, insets.getSystemWindowInsetBottom());
            return insets;
        });
        setContentView(scroll);
        if (state == null) pair(getIntent());
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        pair(intent);
    }

    @Override protected void onResume() {
        super.onResume();
        show();
    }

    private int size(int dp) { return Math.round(dp * getResources().getDisplayMetrics().density); }

    private TextView line(String text, int color, int sp) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(color);
        view.setTextSize(sp);
        view.setPadding(0, size(8), 0, size(8));
        page.addView(view);
        return view;
    }

    private void button(String text, View.OnClickListener action) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setOnClickListener(action);
        page.addView(button);
    }

    private void show() {
        page.removeAllViews();
        line("Shared clipboard", 0xFFFFFF55, 24);
        List<Store.Computer> computers = Store.computers(this);
        if (computers.isEmpty()) {
            line("No computer is connected yet. In the Commander on the computer choose F9, Commands, Phone clipboard, "
                + "and scan the code with this phone's camera.", 0xFF55FFFF, 17);
            return;
        }
        if (!ReceiveService.problem.isEmpty()) line(ReceiveService.problem, 0xFFFF8888, 17);
        Switch receive = new Switch(this);
        receive.setText("Receive what is copied on the computer");
        receive.setTextColor(0xFFFFFFFF);
        receive.setTextSize(17);
        receive.setPadding(0, size(12), 0, size(12));
        receive.setChecked(Store.receiving(this));
        receive.setOnCheckedChangeListener((view, on) -> {
            Store.receiving(this, on);
            ReceiveService.update(this);
        });
        page.addView(receive);
        button("Send the clipboard to the computer", view -> startActivity(new Intent(this, ClipActivity.class)));
        line("Other ways to send: Share, then “Computer's clipboard”, in any app; or the “Clipboard to PC” tile, "
            + "which you can add to the quick settings.", 0xFF55FFFF, 15);
        for (Store.Computer computer : computers) {
            line(computer.name + "\n" + Uri.parse(computer.server).getHost(), 0xFFFFFFFF, 17);
            button("Disconnect " + computer.name, view -> new AlertDialog.Builder(this)
                .setMessage("Disconnect " + computer.name + "?")
                .setPositiveButton("Disconnect", (dialog, which) -> {
                    Store.remove(this, computer.device);
                    ReceiveService.update(this);
                    show();
                })
                .setNegativeButton("Cancel", null).show());
        }
    }

    /** A hivatkozást bármelyik weboldal megnyithatja, ezért a párosítás előtt kérdezünk. */
    private void pair(Intent intent) {
        Uri link = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || link == null) return;
        String server = link.getQueryParameter("server"), key = link.getQueryParameter("key");
        Uri address = server == null ? null : Uri.parse(server);
        boolean secure = address != null && ("https".equals(address.getScheme()) || getResources().getBoolean(R.bool.cleartext));
        if (!secure || address.getHost() == null || address.getUserInfo() != null || !server.endsWith("/")
            || server.replace("?f=clip/", "").contains("?") || server.contains("#") || key == null || !key.matches("[\\w-]{43}")) {
            new AlertDialog.Builder(this).setMessage("This link is not valid.").setPositiveButton("OK", null).show();
            return;
        }
        new AlertDialog.Builder(this).setTitle("Connect to the computer?")
            .setMessage("Server: " + address.getHost() + "\n\nThe computer and this phone will share what you copy. "
                + "Allow it only if you have just scanned the code on your own computer.")
            .setPositiveButton("Connect", (dialog, which) -> new Thread(() -> connect(server, key)).start())
            .setNegativeButton("Cancel", null).show();
    }

    private void connect(String server, String key) {
        String problem = null;
        try {
            JSONObject offer = new JSONObject(Box.takeOffer(server, Box.unbase(key)));
            Store.add(this, offer.optString("name", "PC"), server, offer.getString("secret"));
        } catch (Box.Refused e) {
            problem = e.getMessage();
        } catch (Exception e) {
            problem = "Can't connect: " + e.getMessage();
        }
        String text = problem;
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            if (text != null) {
                new AlertDialog.Builder(this).setMessage(text).setPositiveButton("OK", null).show();
                return;
            }
            ReceiveService.update(this);
            show();
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
            }
        });
    }
}
