
'use client';
import { createContext, useContext, useState, useEffect, useCallback, ReactNode, useRef } from 'react';
import { db } from '@/lib/firebase';
import { collection, getDocs, query, orderBy, onSnapshot, Unsubscribe, where, QuerySnapshot, DocumentData } from 'firebase/firestore';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { defaultFeeSettings } from '@/lib/types';
import type { User, RedemptionOption, Product, Store, Customer, Transaction, PendingOrder, Table, ChallengePeriod, TransactionFeeSettings } from '@/lib/types';

interface DashboardContextType {
  dashboardData: {
    stores: Store[];
    products: Product[];
    customers: Customer[];
    transactions: Transaction[];
    pendingOrders: PendingOrder[];
    users: User[];
    redemptionOptions: RedemptionOption[];
    tables: Table[];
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
  const [tables, setTables] = useState<Table[]>([]);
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
        const storesQuery = isSuperAdmin
            ? collection(db, 'stores')
            : currentUser.role === 'admin'
                ? query(collection(db, 'stores'), where('adminUids', 'array-contains', currentUser.id))
                : query(collection(db, 'stores'), where('__name__', '==', storeId));
        const usersQuery = isSuperAdmin || !storeId
            ? collection(db, 'users')
            : query(collection(db, 'users'), where('storeId', '==', storeId));
        const emptySnapshot = { docs: [] } as unknown as QuerySnapshot<DocumentData>;

        let productCollectionRef, customerCollectionRef, redemptionOptionsCollectionRef, challengePeriodsCollectionRef;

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
            storeId ? getDocs(query(productCollectionRef, orderBy('name'))) : Promise.resolve(emptySnapshot),
            storeId ? getDocs(query(customerCollectionRef, orderBy('joinDate', 'desc'))) : Promise.resolve(emptySnapshot),
            getDocs(usersQuery),
            storeId ? getDocs(query(redemptionOptionsCollectionRef)) : Promise.resolve(emptySnapshot),
            fetchTransactionFeeSettings(),
            storeId ? getDocs(query(challengePeriodsCollectionRef, orderBy('createdAt', 'desc'))) : Promise.resolve(emptySnapshot),
        ]);

        setStores(storesSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Store)));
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
        setTables([]);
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
        const tablesQuery = query(collection(db, 'stores', storeId, 'tables'), orderBy('name'));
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
                        title: "🔔 Pesanan Baru untuk Dapur!",
                        description: `Ada pesanan baru yang perlu disiapkan.`,
                    });
                  }
              }
              return newTransactions;
            });
        }, (error) => console.error("Error listening to transactions: ", error));

        const unsubTables = onSnapshot(tablesQuery, (snapshot) => {
            const newTables = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Table));
            
            setTables(prevTables => {
                // Only notify if there are previous tables to compare against
                if (prevTables.length > 0) {
                    const prevTableIds = new Set(prevTables.map(t => t.id));
                    const newVirtualOrders = newTables.filter(t => 
                        !prevTableIds.has(t.id) && t.isVirtual && t.currentOrder
                    );

                    if (newVirtualOrders.length > 0) {
                        playNotificationSound();
                        newVirtualOrders.forEach(table => {
                             toast({
                                title: "🔔 Pesanan Baru Masuk!",
                                description: `Ada pesanan baru di ${table.name}.`,
                            });
                        });
                    }
                }
                return newTables;
            });
        }, (error) => console.error("Error listening to tables: ", error));
        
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

        unsubscribes = [unsubTransactions, unsubTables, unsubPendingOrders];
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
        tables,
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
