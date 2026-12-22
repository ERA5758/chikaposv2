
'use client';
import { createContext, useContext, useState, useEffect, useCallback, ReactNode, useRef } from 'react';
import { db } from '@/lib/firebase';
import { collection, getDocs, query, orderBy, onSnapshot, Unsubscribe, where, QuerySnapshot, DocumentData, CollectionReference } from 'firebase/firestore';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { defaultFeeSettings } from '@/lib/types';
import type { User, RedemptionOption, Product, Store, Customer, Transaction, PendingOrder, ChallengePeriod, TransactionFeeSettings } from '@/lib/types';

interface DashboardContextType {
  dashboardData: {
    stores: Store[];
    products: Product[];
    customers: Customer[];
    transactions: Transaction[];
    pendingOrders: PendingOrder[];
    users: User[];
    redemptionOptions: RedemptionOption[];
    challengePeriods: ChallengePeriod[];
    feeSettings: TransactionFeeSettings;
  };
  isLoading: boolean;
  refreshData: () => void;
  playNotificationSound: () => void;
}

const DashboardContext = createContext<DashboardContextType | undefined>(undefined);

// A new function to fetch settings using the API route
async function fetchTransactionFeeSettings(): Promise<TransactionFeeSettings> {
    try {
        const response = await fetch('/api/app-settings');
        if (!response.ok) {
            console.error("Failed to fetch app settings, using defaults.");
            return defaultFeeSettings;
        }
        const data = await response.json();
        return { ...defaultFeeSettings, ...data };
    } catch (error) {
        console.error("Failed to fetch app settings, using defaults.", error);
        return defaultFeeSettings;
    }
}


export function DashboardProvider({ children }: { children: ReactNode }) {
  const { currentUser, activeStore, isLoading: isAuthLoading, refreshPradanaTokenBalance } = useAuth();
  const { toast } = useToast();
  const notificationAudioRef = useRef<HTMLAudioElement>(null);

  const [stores, setStores] = useState<Store[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingOrder[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [redemptionOptions, setRedemptionOptions] = useState<RedemptionOption[]>([]);
  const [challengePeriods, setChallengePeriods] = useState<ChallengePeriod[]>([]);
  const [feeSettings, setFeeSettings] = useState<TransactionFeeSettings>(defaultFeeSettings);
  const [isLoading, setIsLoading] = useState(true);
  
  const playNotificationSound = useCallback(() => {
    notificationAudioRef.current?.play().catch(e => console.error("Audio playback failed:", e));
  }, []);

  const refreshData = useCallback(async () => {
    if (!currentUser) return;
    if (currentUser.role !== 'superadmin' && !activeStore) return;

    setIsLoading(true);
    
    try {
        const storeId = activeStore?.id;
        const isSuperAdmin = currentUser.role === 'superadmin';

        // Isolasi antar-toko: pengguna biasa hanya memuat toko dan
        // karyawan tokonya sendiri; superadmin memuat semuanya.
        // Firestore dipakai bersama Chika POS F&B: toko ber-storeType
        // 'fnb' disaring keluar di bawah agar tidak tercampur di retail.
        // Toko lama tanpa storeType tetap dimuat (tenant lama jangan
        // terkunci) selama pengguna memang anggotanya, yang sudah
        // dijamin query per pengguna ini.
        const storesQuery = isSuperAdmin
            ? collection(db, 'stores')
            : currentUser.role === 'admin'
                ? query(collection(db, 'stores'), where('adminUids', 'array-contains', currentUser.id))
                : query(collection(db, 'stores'), where('__name__', '==', storeId));
        const usersQuery = isSuperAdmin || !storeId
            ? collection(db, 'users')
            : query(collection(db, 'users'), where('storeId', '==', storeId));
        const emptySnapshot = { docs: [] } as unknown as QuerySnapshot<DocumentData>;

        let productCollectionRef: CollectionReference<DocumentData> | undefined,
            customerCollectionRef: CollectionReference<DocumentData> | undefined,
            redemptionOptionsCollectionRef: CollectionReference<DocumentData> | undefined,
            challengePeriodsCollectionRef: CollectionReference<DocumentData> | undefined;

        if (storeId) {
             productCollectionRef = collection(db, 'stores', storeId, 'products');
             customerCollectionRef = collection(db, 'stores', storeId, 'customers');
             redemptionOptionsCollectionRef = collection(db, 'stores', storeId, 'redemptionOptions');
             challengePeriodsCollectionRef = collection(db, 'stores', storeId, 'challengePeriods');
        }

        const [
            storesSnapshot,
            productsSnapshot,
            customersSnapshot,
            usersSnapshot,
            redemptionOptionsSnapshot,
            feeSettingsData,
            challengePeriodsSnapshot,
        ] = await Promise.all([
            getDocs(storesQuery),
            productCollectionRef ? getDocs(query(productCollectionRef, orderBy('name'))) : Promise.resolve(emptySnapshot),
            customerCollectionRef ? getDocs(query(customerCollectionRef, orderBy('joinDate', 'desc'))) : Promise.resolve(emptySnapshot),
            getDocs(usersQuery),
            redemptionOptionsCollectionRef ? getDocs(query(redemptionOptionsCollectionRef)) : Promise.resolve(emptySnapshot),
            fetchTransactionFeeSettings(),
            challengePeriodsCollectionRef ? getDocs(query(challengePeriodsCollectionRef, orderBy('createdAt', 'desc'))) : Promise.resolve(emptySnapshot),
        ]);

        setStores(
            storesSnapshot.docs
                .map(doc => ({ id: doc.id, ...doc.data() } as Store))
                .filter(store => store.storeType !== 'fnb')
        );
        setProducts(productsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Product)));
        const loadedUsers = usersSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as User));
        if (!loadedUsers.some(u => u.id === currentUser.id)) loadedUsers.push(currentUser);
        setUsers(loadedUsers);
        setCustomers(customersSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Customer)));
        setRedemptionOptions(redemptionOptionsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as RedemptionOption)));
        setChallengePeriods(challengePeriodsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ChallengePeriod)));
        setFeeSettings(feeSettingsData);
        
        if (activeStore) {
            refreshPradanaTokenBalance();
        }

    } catch (error) {
        console.error("Error fetching static dashboard data: ", error);
        toast({
            variant: 'destructive',
            title: 'Gagal Memuat Data Statis',
            description: 'Terjadi kesalahan saat mengambil data dasar. Beberapa fitur mungkin tidak berfungsi.'
        });
    } finally {
        setIsLoading(false);
    }
  }, [currentUser, activeStore, toast, refreshPradanaTokenBalance]);

  useEffect(() => {
    if (isAuthLoading) {
      setIsLoading(true);
      return;
    }
    
    if (!currentUser) {
        setIsLoading(false);
        // Clear all data if user logs out
        setStores([]);
        setProducts([]);
        setCustomers([]);
        setTransactions([]);
        setPendingOrders([]);
        setUsers([]);
        setRedemptionOptions([]);
        setChallengePeriods([]);
        setFeeSettings(defaultFeeSettings);
        return;
    }

    if (currentUser && (currentUser.role === 'superadmin' || activeStore)) {
        refreshData();
    } else if (currentUser && currentUser.role !== 'superadmin' && !activeStore) {
        setIsLoading(true);
        return;
    }

    let unsubscribes: Unsubscribe[] = [];

    if (currentUser.role !== 'superadmin' && activeStore?.id) {
        const storeId = activeStore.id;
        
        const transactionsQuery = query(collection(db, 'stores', storeId, 'transactions'), orderBy('createdAt', 'desc'));
        const pendingOrdersQuery = query(collection(db, 'pendingOrders'), where('storeId', '==', storeId));

        const unsubTransactions = onSnapshot(transactionsQuery, (snapshot) => {
            setTransactions(prevTransactions => {
              const newTransactions = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Transaction));
              
              if (prevTransactions.length > 0) {
                  const prevTxIds = new Set(prevTransactions.map(t => t.id));
                  const justAdded = newTransactions.filter(t => !prevTxIds.has(t.id));
                  
                  if (justAdded.some(t => t.status === 'Diproses')) {
                    playNotificationSound();
                    toast({
                        title: "🔔 Pesanan Baru Masuk!",
                        description: `Ada transaksi baru yang perlu diproses.`,
                    });
                  }
              }
              return newTransactions;
            });
        }, (error) => console.error("Error listening to transactions: ", error));

        const unsubPendingOrders = onSnapshot(pendingOrdersQuery, (snapshot) => {
            const hasNewOrders = snapshot.docChanges().some(change => 
                change.type === 'added' && 
                change.doc.data().storeId === storeId
            );

            if (hasNewOrders) {
                playNotificationSound();
                toast({
                    title: "Ada Pesanan Baru!",
                    description: "Pesanan baru dari katalog publik telah masuk.",
                });
            }

            setPendingOrders(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PendingOrder)));
        }, (error) => console.error("Error listening to pending orders: ", error));

        unsubscribes = [unsubTransactions, unsubPendingOrders];
    }

    return () => {
        unsubscribes.forEach(unsub => unsub());
    };
  }, [isAuthLoading, currentUser, activeStore, refreshData, toast, playNotificationSound]);

  const value = {
    dashboardData: {
        stores,
        products,
        customers,
        transactions,
        pendingOrders,
        users,
        redemptionOptions,
        challengePeriods,
        feeSettings,
    },
    isLoading,
    refreshData,
    playNotificationSound,
  };

  return (
    <DashboardContext.Provider value={value}>
        {children}
        <audio ref={notificationAudioRef} src="https://cdn.freesound.org/previews/242/242857_4284968-lq.mp3" preload="auto" />
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (context === undefined) {
    throw new Error('useDashboard must be used within a DashboardProvider');
  }
  return context;
}
