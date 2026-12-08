package br.com.contadordemonster;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.DecodeHintType;
import com.google.zxing.MultiFormatReader;
import com.google.zxing.ReaderException;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.Map;

final class CanBarcode {
    private CanBarcode() {}

    static String read(int[] pixels, int width, int height) {
        String result = decode(pixels, width, height);
        if (result != null) return result;

        // Some cans have their codes printed vertically.
        int[] rotated = new int[pixels.length];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                rotated[x * height + (height - 1 - y)] = pixels[y * width + x];
            }
        }
        return decode(rotated, height, width);
    }

    private static String decode(int[] pixels, int width, int height) {
        Map<DecodeHintType, Object> hints = new EnumMap<>(DecodeHintType.class);
        hints.put(DecodeHintType.POSSIBLE_FORMATS, Arrays.asList(BarcodeFormat.EAN_13, BarcodeFormat.UPC_A));
        hints.put(DecodeHintType.TRY_HARDER, Boolean.TRUE);
        try {
            String value = new MultiFormatReader().decode(new BinaryBitmap(
                new HybridBinarizer(new RGBLuminanceSource(width, height, pixels))), hints).getText();
            return value.length() == 12 ? "0" + value : value;
        } catch (ReaderException ignored) {
            return null;
        }
    }
}
