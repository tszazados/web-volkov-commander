package io.github.tszazados.webcommander;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/** A gépről jött kép a vágólapon egy hivatkozás; amelyik appba beillesztik, a rendszertől csak ahhoz kap jogot. */
public final class ImageProvider extends ContentProvider {
    private static final int KEEP = 3; // a legutóbbiak, hogy egy éppen folyó beillesztés ne szakadjon meg

    private static File folder(Context context) { return new File(context.getCacheDir(), "images"); }

    static Uri store(Context context, String type, byte[] data) throws IOException {
        File folder = folder(context);
        folder.mkdirs();
        File[] old = folder.listFiles();
        if (old != null) {
            java.util.Arrays.sort(old, (a, b) -> b.getName().compareTo(a.getName()));
            for (int i = KEEP - 1; i < old.length; i++) old[i].delete();
        }
        String name = System.currentTimeMillis() + (type.equals("image/png") ? ".png" : ".jpg");
        Clips.write(new File(folder, name), data);
        return Uri.parse("content://io.github.tszazados.webcommander.images/" + name);
    }

    private File file(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches("[0-9]+\\.(png|jpg)")) throw new FileNotFoundException();
        return new File(folder(getContext()), name);
    }

    @Override public boolean onCreate() { return true; }

    @Override public String getType(Uri uri) { return String.valueOf(uri).endsWith(".png") ? "image/png" : "image/jpeg"; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!mode.equals("r")) throw new FileNotFoundException("Read only");
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] arguments, String order) {
        MatrixCursor cursor = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        try {
            File file = file(uri);
            cursor.addRow(new Object[] {file.getName(), file.length()});
        } catch (FileNotFoundException e) {
            // üres lista
        }
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] arguments) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] arguments) { throw new UnsupportedOperationException(); }
}
