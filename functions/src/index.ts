'use server';
import { onDocumentCreated, onDocumentUpdated } from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { initializeApp, getApps } from "firebase-admin/app";

// Initialize Firebase Admin SDK if not already initialized
if (getApps().length === 0) {
    initializeApp();
}
const db = getFirestore();

// Catatan WhatsApp (26 Des 2026): functions ini TIDAK lagi
// mengirim WhatsApp. Notifikasi hasil top-up ke owner + grup
// admin dan ringkasan penjualan harian dipindah ke server
// Next.js Retail (decideTopUp + cron daily-sales-summary) yang
// mengirim dari nomor WhatsApp toko sendiri lewat MiraHub;
// gateway nomor pusat di functions dimatikan. Deploy functions
// diperlukan agar versi lama yang masih mengirim dari nomor
// pusat berhenti.


/**
 * Main function to handle all queued tasks.
 * It orchestrates order processing and distribution.
 */
export const processPujaseraQueue = onDocumentCreated("Pujaseraqueue/{jobId}", async (event) => {
    const snapshot = event.data;
    if (!snapshot) {
        logger.info("No data associated with the event, exiting.");
        return;
    }

    const jobData = snapshot.data();
    const { type, payload } = jobData;

    try {
        await snapshot.ref.update({ status: 'processing', startedAt: FieldValue.serverTimestamp() });
        switch (type) {
            case 'pujasera-order':
                await handlePujaseraOrder(payload);
                await snapshot.ref.update({ status: 'completed', processedAt: FieldValue.serverTimestamp() });
                break;
            default:
                logger.warn(`Unknown job type: ${type}`);
                await snapshot.ref.update({ status: 'unknown_type', error: `Unknown job type: ${type}`, processedAt: FieldValue.serverTimestamp() });
        }
    } catch (error: any) {
        logger.error(`Failed to process job ${snapshot.id} of type ${type}:`, error);
        await snapshot.ref.update({ status: 'failed', error: error.message, processedAt: FieldValue.serverTimestamp() });
    }
});


async function handlePujaseraOrder(payload: any) {
    const { pujaseraId, customer, cart, subtotal, taxAmount, serviceFeeAmount, totalAmount, paymentMethod, staffId, pointsEarned, pointsToRedeem, tableId, isFromCatalog } = payload;
    
    if (!pujaseraId || !customer || !cart || cart.length === 0) {
        throw new Error("Data pesanan tidak lengkap.");
    }
    
    const batch = db.batch();
    
    const pujaseraStoreRef = db.doc(`stores/${pujaseraId}`);
    const pujaseraStoreDoc = await pujaseraStoreRef.get();
    if (!pujaseraStoreDoc.exists) throw new Error("Pujasera tidak ditemukan.");
    
    const pujaseraData = pujaseraStoreDoc.data()!;
    const pujaseraCounter = pujaseraData.transactionCounter || 0;
    const newReceiptNumber = pujaseraCounter + 1;
    
    // Group items by tenant for distribution
    const itemsByTenant: { [key: string]: { storeName: string, items: any[] } } = {};
    for (const item of cart) {
        if (!item.storeId || !item.storeName) continue;
        if (!itemsByTenant[item.storeId]) {
            itemsByTenant[item.storeId] = { storeName: item.storeName, items: [] };
        }
        itemsByTenant[item.storeId].items.push(item);
    }
    
    // Main Transaction
    const newTxRef = db.collection('stores').doc(pujaseraId).collection('transactions').doc();
    const newTransactionData: { [key: string]: any } = {
        receiptNumber: newReceiptNumber,
        storeId: pujaseraId,
        customerId: customer.id || 'N/A',
        customerName: customer.name || 'Guest',
        staffId: staffId || 'catalog-system',
        createdAt: new Date().toISOString(),
        items: cart,
        subtotal, taxAmount, serviceFeeAmount, discountAmount: 0,
        totalAmount,
        paymentMethod,
        status: 'Diproses',
        pointsEarned: pointsEarned || 0,
        pointsRedeemed: pointsToRedeem || 0,
        tableId: tableId || undefined,
        pujaseraGroupSlug: pujaseraData.pujaseraGroupSlug,
        notes: isFromCatalog ? 'Pesanan dari Katalog Publik' : '',
        itemsStatus: {} // Initialize status tracking
    };
    
    newTransactionData.itemsStatus = Object.keys(itemsByTenant).reduce((acc, tenantId) => ({ ...acc, [tenantId]: 'Diproses' }), {});
    batch.set(newTxRef, newTransactionData);

    // Create sub-transactions for each tenant
    for (const tenantId in itemsByTenant) {
        const tenantInfo = itemsByTenant[tenantId];
        const tenantItems = tenantInfo.items;
        const tenantSubtotal = tenantItems.reduce((sum, item) => sum + item.price * item.quantity, 0);

        // Use a predictable ID for the sub-transaction
        const subTransactionId = `${newTxRef.id}_${tenantId}`;
        const newTenantTransactionRef = db.collection('stores').doc(tenantId).collection('transactions').doc(subTransactionId);
        
        batch.set(newTenantTransactionRef, {
            receiptNumber: newReceiptNumber,
            storeId: tenantId,
            customerId: customer.id,
            customerName: customer.name,
            createdAt: newTransactionData.createdAt,
            items: tenantItems,
            subtotal: tenantSubtotal,
            totalAmount: tenantSubtotal,
            status: 'Diproses',
            notes: `Bagian dari pesanan pujasera #${String(newReceiptNumber).padStart(6, '0')}`,
            parentTransactionId: newTxRef.id,
            pujaseraId: pujaseraId,
        });
    }

    // Handle table updates if it's a catalog order to be paid at cashier
    if (isFromCatalog && paymentMethod === 'kasir' && tableId) {
        const tableRef = db.doc(`stores/${pujaseraId}/tables/${tableId}`);
        batch.update(tableRef, {
            'currentOrder.transactionId': newTxRef.id
        });
    } else if (tableId && paymentMethod !== 'Belum Dibayar') { // For POS orders
         const tableRef = db.doc(`stores/${pujaseraId}/tables/${tableId}`);
         batch.update(tableRef, {
            status: 'Terisi',
            currentOrder: {
                items: cart,
                totalAmount: totalAmount,
                orderTime: newTransactionData.createdAt,
                transactionId: newTxRef.id
            }
        });
    }

    // Handle token deduction
    const settingsDoc = await db.doc('appSettings/transactionFees').get();
    const feeSettings = settingsDoc.data() || {};
    const feePercentage = feeSettings.feePercentage ?? 0.005;
    const minFeeRp = feeSettings.minFeeRp ?? 500;
    const maxFeeRp = feeSettings.maxFeeRp ?? 2500;
    const tokenValueRp = feeSettings.tokenValueRp ?? 1000;
    const feeFromPercentage = totalAmount * feePercentage;
    const feeCappedAtMin = Math.max(feeFromPercentage, minFeeRp);
    const feeCappedAtMax = Math.min(feeCappedAtMin, maxFeeRp);
    const transactionFee = feeCappedAtMax / tokenValueRp;
    batch.update(pujaseraStoreRef, { 
        transactionCounter: FieldValue.increment(1),
        pradanaTokenBalance: FieldValue.increment(-transactionFee)
    });

    await batch.commit();
}


/**
 * Triggers when a new top-up request is created.
 * It syncs the request to the store's subcollection for history.
 * The notification is now handled by the API route.
 */
export const onTopUpRequestCreate = onDocumentCreated("topUpRequests/{requestId}", async (event) => {
    const snapshot = event.data;
    if (!snapshot) {
        logger.info("No data for onTopUpRequestCreate event, exiting.");
        return;
    }

    const requestData = snapshot.data();
    const { storeId } = requestData;

    if (!storeId) {
        logger.error("Top-up request is missing 'storeId'.", { id: snapshot.id });
        return;
    }

    try {
        // Sync data to the store's subcollection for their history
        const historyRef = db.collection('stores').doc(storeId).collection('topUpRequests').doc(snapshot.id);
        await historyRef.set(requestData);
        logger.info(`Synced top-up request ${snapshot.id} to store ${storeId}`);
    } catch (error) {
        logger.error(`Failed to sync new top-up request ${snapshot.id} for store ${storeId}:`, error);
    }
});


/**
 * Handles logic when a top-up request is updated (approved/rejected).
 * Sends notifications to the customer and admin group.
 */

/**
 * Handles logic when a top-up request is updated (approved/rejected).
 * Only syncs the status back to the store's subcollection;
 * WhatsApp notifications are sent by the Next.js server
 * (decideTopUp) from the store's own WhatsApp number.
 */
export const onTopUpRequestUpdate = onDocumentUpdated("topUpRequests/{requestId}", async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();

  if (!before || !after) {
    logger.info("No data change detected in onTopUpRequestUpdate, exiting.");
    return;
  }

  if (before.status !== 'pending' || before.status === after.status) {
    return;
  }

  const { storeId } = after;
  const requestId = event.params.requestId;

  if (!storeId) {
    logger.error(`Request ${requestId} is missing 'storeId'. Cannot process update.`);
    return;
  }

  try {
    const historyRef = db.collection('stores').doc(storeId).collection('topUpRequests').doc(requestId);
    await historyRef.update({ status: after.status, processedAt: FieldValue.serverTimestamp() });
    logger.info(`Synced status update for request ${requestId} to store ${storeId}`);
  } catch (syncError) {
    logger.error(`Failed to sync status for request ${requestId} to store ${storeId}:`, syncError);
  }
});
